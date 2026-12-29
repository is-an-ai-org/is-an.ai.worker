import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { S3Client } from '@aws-sdk/client-s3';

function event(path, method = 'GET', body, headers = {}) {
  const url = new URL(path, 'https://api.is-an.ai');
  return {
    version: '2.0',
    routeKey: '$default',
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    headers: { host: url.host, 'content-type': 'application/json', ...headers },
    requestContext: { http: { method, path: url.pathname, sourceIp: '127.0.0.1' } },
    isBase64Encoded: false,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

test('AWS Lambda entry point, organization settings, database, and S3 upload flow', async (t) => {
  Object.assign(process.env, {
    AWS_ACCESS_KEY_ID: 'test-key',
    AWS_SECRET_ACCESS_KEY: 'test-secret',
    AWS_EC2_METADATA_DISABLED: 'true',
    S3_REGION: 'ap-northeast-2',
    DYNAMODB_USERS_TABLE: 'test-users',
    DYNAMODB_SUBDOMAINS_TABLE: 'test-domains',
    DYNAMODB_AUTH_STATE_TABLE: 'test-state',
    S3_SITES_BUCKET: 'test-sites',
    SECRETS_ARN: '',
    GITHUB_OWNER: 'test-aws-org',
    GITHUB_REPO: 'is-an.ai',
    GITHUB_BOT_NAME: 'test-bot',
    GITHUB_BOT_EMAIL: 'test-bot@example.com',
    GITHUB_CLIENT_ID: 'test-client',
    GITHUB_APP_CLIENT_ID: 'test-app',
    GITHUB_APP_INSTALLATION_ID: '123',
    GITHUB_REDIRECT_URI: 'https://api.is-an.ai/v1/user/auth/github/callback',
  });
  const { default: production } = await import('../dist/lambda.js');
  assert.equal((await production.handler(event('/'), {})).statusCode, 200);
  const outputs = JSON.parse(readFileSync('dist/api-metafile.json')).outputs;
  for (const output of Object.values(outputs)) {
    for (const dependency of output.imports) {
      assert.ok(
        !dependency.external || builtinModules.includes(dependency.path.replace(/^node:/, ''))
      );
    }
  }

  buildSync({
    entryPoints: ['src/lambda.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    outfile: 'dist/test-lambda.cjs',
  });
  const {
    default: { handler },
  } = await import('../dist/test-lambda.cjs');
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  let secretReads = 0;
  process.env.SECRETS_ARN = 'test-secrets';
  t.mock.method(SecretsManagerClient.prototype, 'send', async (command) => {
    assert.equal(command.input.SecretId, 'test-secrets');
    secretReads++;
    return {
      SecretString: JSON.stringify({
        JWT_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
        GITHUB_APP_SECRET: pem,
        ADMIN_API_KEY: 'test-admin',
        ACCOUNT_TIER_ADMIN_KEY: 'test-tier-admin',
      }),
    };
  });
  const authStates = new Map();
  const domains = new Map([
    [
      'existing-site',
      { id: 'existing', name: 'existing-site', ownerId: 'test-user', record: '[]' },
    ],
    [
      '_vercel.existing-site',
      { id: 'vendor', name: '_vercel.existing-site', ownerId: 'test-user', record: '[]' },
    ],
  ]);
  const accounts = [
    { id: 'test-user', provider: 'github', providerId: '111', email: 'test@example.com' },
    { id: 'second-user', provider: 'github', providerId: '222', email: 'second@example.com' },
  ];
  t.mock.method(DynamoDBDocumentClient.prototype, 'send', async (command) => {
    const input = command.input;
    if (command.constructor.name === 'PutCommand') {
      if (input.TableName === 'test-domains') domains.set(input.Item.name, input.Item);
      else {
        assert.equal(input.TableName, 'test-state');
        authStates.set(input.Item.stateKey, input.Item);
      }
      return {};
    }
    if (command.constructor.name === 'DeleteCommand') {
      if (input.TableName === 'test-domains') {
        for (const [name, item] of domains) if (item.id === input.Key.id) domains.delete(name);
      } else authStates.delete(input.Key.stateKey);
      return {};
    }
    if (command.constructor.name === 'GetCommand' && input.TableName === 'test-state') {
      return { Item: authStates.get(input.Key.stateKey) };
    }
    if (command.constructor.name === 'GetCommand' && input.TableName === 'test-domains') {
      assert.equal(input.ConsistentRead, true);
      return { Item: [...domains.values()].find(({ id }) => id === input.Key.id) };
    }
    if (command.constructor.name === 'GetCommand') {
      assert.equal(input.TableName, 'test-users');
      assert.equal(input.ConsistentRead, true);
      return { Item: accounts.find(({ id }) => id === input.Key.id) };
    }
    if (command.constructor.name === 'UpdateCommand' && input.TableName === 'test-domains') {
      const site = [...domains.values()].find(({ id }) => id === input.Key.id);
      assert.equal(input.ConditionExpression, 'ownerId = :owner');
      assert.equal(site.ownerId, input.ExpressionAttributeValues[':owner']);
      assert.equal(input.UpdateExpression, 'SET hostingStats = :stats, updatedAt = :now');
      site.hostingStats = input.ExpressionAttributeValues[':stats'];
      site.updatedAt = input.ExpressionAttributeValues[':now'];
      return {};
    }
    if (command.constructor.name === 'UpdateCommand') {
      assert.equal(input.TableName, 'test-users');
      assert.equal(input.ConditionExpression, 'attribute_exists(id)');
      const account = accounts.find(({ id }) => id === input.Key.id);
      if (!account) throw new ConditionalCheckFailedException({ $metadata: {} });
      account.tier = input.ExpressionAttributeValues[':tier'];
      return {};
    }
    assert.ok(['QueryCommand', 'ScanCommand'].includes(command.constructor.name));
    if (input.TableName === 'test-users') {
      return {
        Items: accounts.filter(({ email }) => email === input.ExpressionAttributeValues[':e']),
      };
    }
    assert.equal(input.TableName, 'test-domains');
    const allDomains = [...domains.values()];
    if (input.IndexName === 'name-index') {
      return {
        Items: allDomains.filter(({ name }) => name === input.ExpressionAttributeValues[':n']),
      };
    }
    if (input.IndexName === 'owner-index') {
      return {
        Items: allDomains.filter(
          ({ ownerId }) => ownerId === input.ExpressionAttributeValues[':o']
        ),
      };
    }
    return { Items: allDomains };
  });
  const githubWrites = [];
  const githubDeletes = [];
  // Record files that exist in the records repo but not in the database.
  const repoOnly = new Set();
  const siteObjects = new Set();
  const siteLists = [];
  let pageSize = 1000;
  const originalS3Send = S3Client.prototype.send;
  t.mock.method(S3Client.prototype, 'send', async function (command) {
    const input = command.input;
    if (command.constructor.name === 'ListObjectsV2Command') {
      siteLists.push(input.Prefix);
      const keys = [...siteObjects].filter((key) => key.startsWith(input.Prefix));
      const start = Number(input.ContinuationToken ?? 0);
      const end = start + pageSize;
      return {
        Contents: keys
          .slice(start, end)
          .map((Key) => ({ Key, Size: Key.endsWith('.html') ? 5 : 2 })),
        IsTruncated: end < keys.length,
        NextContinuationToken: end < keys.length ? String(end) : undefined,
      };
    }
    if (command.constructor.name === 'HeadObjectCommand') {
      assert.ok(siteObjects.has(input.Key));
      return { ContentType: input.Key.endsWith('.html') ? 'text/html' : 'image/webp' };
    }
    if (command.constructor.name === 'DeleteObjectCommand') {
      siteObjects.delete(input.Key);
      return {};
    }
    return originalS3Send.call(this, command);
  });
  t.mock.method(globalThis, 'fetch', async (url, options = {}) => {
    const target = new URL(url);
    assert.equal(target.hostname, 'api.github.com');
    if (target.pathname === '/app/installations/123/access_tokens') {
      return Response.json({ token: 'test-github-token' });
    }
    assert.ok(target.pathname.startsWith('/repos/test-aws-org/is-an.ai/'));
    const recordFile = target.pathname.match(/\/contents\/records\/(.+)\.json$/);
    if (recordFile && (options.method ?? 'GET') === 'GET') {
      const name = decodeURIComponent(recordFile[1]);
      if (!domains.has(name) && !repoOnly.has(name)) {
        return Response.json({ message: 'Not Found' }, { status: 404 });
      }
      const body = { description: '', owner: { email: 'x@noreply.com' }, record: [] };
      return Response.json({
        content: Buffer.from(JSON.stringify(body)).toString('base64'),
        encoding: 'base64',
        sha: `sha-${name}`,
      });
    }
    if (recordFile && options.method === 'DELETE') {
      const name = decodeURIComponent(recordFile[1]);
      githubDeletes.push(name);
      repoOnly.delete(name);
      return Response.json({});
    }
    if (options.method === 'PUT') {
      githubWrites.push(JSON.parse(options.body));
      return Response.json({});
    }
    assert.equal(target.pathname, '/repos/test-aws-org/is-an.ai/git/trees/main');
    return Response.json({
      tree: [...domains.keys()]
        .filter((name) => name !== 'unlisted-site')
        .map((name) => ({ path: `records/${name}.json`, type: 'blob' })),
    });
  });

  const login = await handler(event('/v1/user/auth/github'), {});
  assert.equal(login.statusCode, 302);
  assert.equal(new URL(login.headers.location).searchParams.get('client_id'), 'test-client');
  domains.set('unlisted-site', {
    id: 'unlisted',
    name: 'unlisted-site',
    ownerId: 'test-user',
    record: '[]',
  });
  for (const version of ['v1', 'v3']) {
    const response = await handler(event(`/${version}/domain`), {});
    assert.equal(response.statusCode, 200);
    assert.ok(
      !JSON.parse(response.body).some((domain) => domain.subdomainName === 'unlisted-site')
    );
    assert.ok(domains.has('unlisted-site'));
  }
  domains.delete('unlisted-site');
  assert.equal(
    (await handler(event('/admin/domain-count?email=test@example.com'), {})).statusCode,
    401
  );
  const count = await handler(
    event('/admin/domain-count?email=test@example.com', 'GET', undefined, {
      'x-admin-key': 'test-admin',
    }),
    {}
  );
  assert.equal(JSON.parse(count.body).count, 1);

  for (const step of ['prepare', 'confirm']) {
    assert.equal(
      (await handler(event(`/v3/hosting/new-site/${step}`, 'POST', {}), {})).statusCode,
      401
    );
  }
  const { SignJWT } = await import('jose');
  const jwt = await new SignJWT({ sub: 'test-user', name: 'Test User' })
    .setProtectedHeader({ alg: 'RS256' })
    .setExpirationTime('5m')
    .sign(privateKey);
  const headers = { authorization: `Bearer ${jwt}` };
  await t.test(
    'domain create and update routes reject duplicate records before writing',
    async () => {
      const txt = { type: 'TXT', value: 'kata-verify=duplicate' };
      const writesBefore = githubWrites.length;
      for (const [method, path] of [
        ['POST', '/v1/domain'],
        ['POST', '/v2/domain'],
        ['POST', '/v3/domain'],
        ['PUT', '/v1/domain/existing-site'],
        ['PUT', '/v3/domain/existing-site'],
      ]) {
        const result = await handler(
          event(
            path,
            method,
            {
              subdomainName: 'duplicate-site',
              description: '',
              record: [txt, txt],
            },
            headers
          ),
          {}
        );
        assert.equal(result.statusCode, 400, result.body);
        assert.match(result.body, /Duplicate DNS record/);
      }
      assert.equal(githubWrites.length, writesBefore);
    }
  );
  const files = [{ path: 'index.html', size: 5, contentType: 'text/html' }];
  const prepared = await handler(
    event('/v3/hosting/new-site/prepare', 'POST', { files }, headers),
    {}
  );
  assert.equal(prepared.statusCode, 200);
  const upload = new URL(JSON.parse(prepared.body).uploadUrls[0].url);
  assert.equal(upload.hostname, 'test-sites.s3.ap-northeast-2.amazonaws.com');
  assert.equal(upload.pathname, '/sites/new-site/index.html');
  assert.ok(upload.searchParams.has('X-Amz-Signature'));
  siteObjects.add('sites/new-site/index.html');
  const confirmed = await handler(
    event('/v3/hosting/new-site/confirm', 'POST', { files }, headers),
    {}
  );
  assert.equal(confirmed.statusCode, 201);
  assert.equal(githubWrites.length, 1);
  assert.equal(githubWrites[0].author.name, 'test-bot');
  const record = JSON.parse(Buffer.from(githubWrites[0].content, 'base64').toString());
  assert.equal(record.record[0].value, 'd2t4ubtfjuejkc.cloudfront.net');
  assert.ok(domains.has('new-site'));
  assert.equal(secretReads, 1);

  const getHosting = (path) => handler(event('/v3/hosting/' + path, 'GET', undefined, headers), {});
  await t.test('confirm saves S3 totals and both hosting reads support older sites', async () => {
    const site = domains.get('new-site');
    assert.deepEqual(site.hostingStats, { fileCount: 1, totalSize: 5 });
    siteObjects.add('sites/new-site/images/photo 1.webp');
    pageSize = 1;
    const updated = await handler(
      event('/v3/hosting/new-site/confirm', 'POST', { files }, headers),
      {}
    );
    assert.equal(updated.statusCode, 200);
    const expected = { fileCount: 2, totalSize: 7 };
    assert.deepEqual(site.hostingStats, expected);
    const checkTotals = async () => {
      const [listed] = JSON.parse((await getHosting('my')).body);
      const detail = JSON.parse((await getHosting('NEW-SITE')).body);
      assert.deepEqual(listed, detail);
      assert.equal(listed.fileCount, expected.fileCount);
      assert.equal(listed.totalSize, expected.totalSize);
    };
    const before = siteLists.length;
    await checkTotals();
    assert.equal(siteLists.length, before);
    delete site.hostingStats;
    await checkTotals();
    assert.equal(siteLists.length, before + 4);
    pageSize = 1000;
  });

  await t.test('only the current owner may request download links', async () => {
    const before = siteLists.length;
    assert.equal((await handler(event('/v3/hosting/new-site/files'), {})).statusCode, 401);
    assert.equal((await getHosting('missing/files')).statusCode, 404);
    const site = domains.get('new-site');
    site.ownerId = 'second-user';
    assert.equal((await getHosting('new-site/files')).statusCode, 403);
    site.ownerId = 'test-user';
    assert.equal(siteLists.length, before);
  });

  await t.test('download links preserve relative paths and cover every S3 page', async () => {
    pageSize = 1;
    siteObjects.add('sites/new-site-other/index.html');
    const response = await getHosting('NEW-site/files');
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    const { files: downloads } = JSON.parse(response.body);
    assert.deepEqual(
      downloads.map(({ path, size, contentType }) => ({ path, size, contentType })),
      [
        { path: 'index.html', size: 5, contentType: 'text/html' },
        { path: 'images/photo 1.webp', size: 2, contentType: 'image/webp' },
      ]
    );
    for (const file of downloads) {
      const url = new URL(file.url);
      assert.equal(url.hostname, 'test-sites.s3.ap-northeast-2.amazonaws.com');
      assert.equal(decodeURIComponent(url.pathname), '/sites/new-site/' + file.path);
      assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
      assert.ok(url.searchParams.has('X-Amz-Signature'));
    }
    assert.deepEqual(JSON.parse((await getHosting('existing-site/files')).body), { files: [] });
    siteObjects.delete('sites/new-site-other/index.html');
    pageSize = 1000;
  });

  await t.test('OAuth callbacks only complete in the browser that started them', async () => {
    const login = await handler(
      event('/v1/user/auth/github?nonce=abcdefghijklmnopqrstuvwxyz012345'),
      {}
    );
    const cookie = login.cookies?.find((value) => value.startsWith('github_oauth_state='));
    assert.ok(cookie, JSON.stringify(login));
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /Path=\/v1\/user\/auth\/github/);
    const state = new URL(login.headers.location).searchParams.get('state');
    assert.equal(cookie.split(';')[0], `github_oauth_state=${state}`);

    for (const cookieHeader of [undefined, 'github_oauth_state=someone-else']) {
      const callback = await handler(
        event(
          `/v1/user/auth/github/callback?code=x&state=${state}`,
          'GET',
          undefined,
          cookieHeader ? { cookie: cookieHeader } : {}
        ),
        {}
      );
      assert.equal(callback.statusCode, 302);
      const location = decodeURIComponent(callback.headers.location);
      assert.match(location, /\/auth\/callback\?error=.*40302/);
      assert.doesNotMatch(location, /token=/);
    }
  });

  await t.test('reserved names follow reserved.json', async () => {
    for (const [name, available] of [
      ['admin', false],
      ['x.admin', false],
      ['support', false],
      ['callback', true],
    ]) {
      const result = await handler(event(`/v2/domain/available/${name}`), {});
      assert.equal(JSON.parse(result.body).available, available, name);
    }
    const confirm = await handler(
      event('/v3/hosting/admin/confirm', 'POST', { files: [] }, headers),
      {}
    );
    assert.equal(confirm.statusCode, 400, confirm.body);
  });

  await t.test('names still published in the records repo are not handed out', async () => {
    repoOnly.add('dangling-site');
    const writesBefore = githubWrites.length;
    for (const step of ['prepare', 'confirm']) {
      const result = await handler(
        event(`/v3/hosting/dangling-site/${step}`, 'POST', { files }, headers),
        {}
      );
      assert.equal(result.statusCode, 409, `${step}: ${result.body}`);
      assert.doesNotMatch(result.body, /uploadUrls/);
    }
    const created = await handler(
      event(
        '/v3/domain',
        'POST',
        {
          subdomainName: 'dangling-site',
          description: '',
          record: [{ type: 'A', value: '203.0.113.1' }],
        },
        headers
      ),
      {}
    );
    assert.equal(created.statusCode, 409, created.body);
    assert.equal(githubWrites.length, writesBefore);
    repoOnly.delete('dangling-site');
  });

  await t.test('deleting a base removes its vendor records and site files', async () => {
    domains.set('_acme-challenge.new-site', {
      id: 'acme',
      name: '_acme-challenge.new-site',
      ownerId: 'test-user',
      record: '[]',
    });
    siteObjects.add('sites/new-site/index.html');
    const deleted = await handler(event('/v3/domain/new-site', 'DELETE', undefined, headers), {});
    assert.equal(deleted.statusCode, 200, deleted.body);
    assert.deepEqual(githubDeletes.slice(-2), ['_acme-challenge.new-site', 'new-site']);
    assert.ok(!domains.has('_acme-challenge.new-site'));
    assert.ok(!domains.has('new-site'));
    assert.equal(siteObjects.size, 0);
    // Later tests count new-site toward test-user's quota.
    domains.set('new-site', {
      id: 'new-site',
      name: 'new-site',
      ownerId: 'test-user',
      record: '[]',
    });
  });

  await t.test('vendor records are capped per base and orphans can be cleaned up', async () => {
    for (let i = 0; i < 10; i++) {
      const name = `_v${i}.existing-site`;
      domains.set(name, { id: `v${i}`, name, ownerId: 'test-user', record: '[]' });
    }
    domains.delete('_vercel.existing-site');
    const capped = await handler(
      event(
        '/v3/domain',
        'POST',
        {
          subdomainName: '_extra.existing-site',
          description: '',
          record: [{ type: 'TXT', value: 'x' }],
        },
        headers
      ),
      {}
    );
    assert.equal(capped.statusCode, 400, capped.body);
    assert.match(capped.body, /maximum number of vendor records \(10\)/);
    for (let i = 0; i < 10; i++) domains.delete(`_v${i}.existing-site`);

    domains.set('_gh.gone', { id: 'orphan', name: '_gh.gone', ownerId: 'test-user', record: '[]' });
    const admin = { 'x-admin-key': 'test-admin' };
    const dryRun = await handler(
      event('/admin/cleanup-orphan-vendors', 'POST', undefined, admin),
      {}
    );
    assert.deepEqual(JSON.parse(dryRun.body), {
      applied: false,
      orphans: [{ name: '_gh.gone', ownerId: 'test-user' }],
    });
    assert.ok(domains.has('_gh.gone'));
    const applied = await handler(
      event('/admin/cleanup-orphan-vendors?apply=1', 'POST', undefined, admin),
      {}
    );
    assert.deepEqual(JSON.parse(applied.body), { applied: true, deleted: ['_gh.gone'] });
    assert.ok(!domains.has('_gh.gone'));
  });

  await t.test('server errors do not echo upstream messages', async () => {
    const failing = t.mock.method(globalThis, 'fetch', async () => {
      return Response.json({ message: 'Bad credentials' }, { status: 401 });
    });
    const result = await handler(event('/v1/domain'), {});
    failing.mock.restore();
    assert.equal(result.statusCode, 500);
    assert.doesNotMatch(result.body, /credentials|GitHub/);
    assert.match(result.body, /Internal server error/);
  });

  await t.test(
    'the admin tier API changes quota enforcement for the targeted account',
    async () => {
      assert.equal((await handler(event('/v3/domain/my/limit'), {})).statusCode, 401);

      const secondJwt = await new SignJWT({ sub: 'second-user', name: 'Second User' })
        .setProtectedHeader({ alg: 'RS256' })
        .setExpirationTime('5m')
        .sign(privateKey);
      const secondHeaders = { authorization: `Bearer ${secondJwt}` };
      const readLimit = async (accountHeaders) => {
        const result = await handler(
          event('/v3/domain/my/limit', 'GET', undefined, accountHeaders),
          {}
        );
        assert.equal(result.statusCode, 200);
        return JSON.parse(result.body).limit;
      };
      const setTier = (id, tier, key = 'test-tier-admin') =>
        handler(event(`/admin/users/${id}/tier`, 'PUT', { tier }, { 'x-admin-key': key }), {});

      assert.equal(await readLimit(secondHeaders), 5);
      assert.equal((await setTier('second-user', 'pro', 'test-admin')).statusCode, 401);
      assert.equal((await setTier('second-user', 'enterprise')).statusCode, 400);
      assert.equal((await setTier('missing-user', 'pro')).statusCode, 404);
      assert.equal(await readLimit(secondHeaders), 5);

      const upgraded = await setTier('second-user', 'pro');
      assert.equal(upgraded.statusCode, 200);
      assert.deepEqual(JSON.parse(upgraded.body), {
        userId: 'second-user',
        tier: 'pro',
        limit: 50,
      });
      assert.equal(await readLimit(secondHeaders), 50);
      assert.equal(await readLimit(headers), 5);

      for (const [ownerId, prefix, count] of [
        ['test-user', 'regular', 3],
        ['second-user', 'pro', 49],
      ]) {
        for (let i = 0; i < count; i++) {
          const name = `${prefix}-${i}`;
          domains.set(name, { id: name, name, ownerId, record: '[]' });
        }
      }
      domains.set('_vercel.pro-0', {
        id: 'pro-vendor',
        name: '_vercel.pro-0',
        ownerId: 'second-user',
        record: '[]',
      });

      const createDomain = (subdomainName, accountHeaders) =>
        handler(
          event(
            '/v3/domain',
            'POST',
            {
              subdomainName,
              description: '',
              record: [{ type: 'CNAME', value: 'example.com' }],
            },
            accountHeaders
          ),
          {}
        );
      const regularDenied = await createDomain('regular-extra', headers);
      assert.equal(regularDenied.statusCode, 400);
      assert.match(regularDenied.body, /^\[40403\].*\(5\)$/);

      const proAllowed = await createDomain('pro-extra', secondHeaders);
      assert.equal(proAllowed.statusCode, 200);
      const proDenied = await createDomain('pro-over-limit', secondHeaders);
      assert.equal(proDenied.statusCode, 400);
      assert.match(proDenied.body, /^\[40403\].*\(50\)$/);
      assert.equal(githubWrites.length, 2);

      const adminCount = await handler(
        event('/admin/domain-count?email=second@example.com', 'GET', undefined, {
          'x-admin-key': 'test-admin',
        }),
        {}
      );
      assert.deepEqual(JSON.parse(adminCount.body), {
        email: 'second@example.com',
        count: 50,
        limit: 50,
        allowed: false,
      });

      assert.equal((await setTier('second-user', 'free')).statusCode, 200);
      assert.equal(await readLimit(secondHeaders), 5);
      assert.ok(domains.has('pro-extra'));
    }
  );
});

test('record arrays keep distinct values and reject duplicate MX entries', async () => {
  buildSync({
    entryPoints: ['src/utils/github/github.dto.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: 'dist/test-record-schema.cjs',
  });
  const { recordArraySchema } = await import('../dist/test-record-schema.cjs');
  assert.equal(
    recordArraySchema.safeParse([
      { type: 'TXT', value: 'first' },
      { type: 'TXT', value: 'second' },
      { type: 'CNAME', value: 'example.com' },
      { type: 'TXT', value: 'example.com' },
    ]).success,
    true
  );
  const mx = { preference: 10, exchange: 'mail.example.com' };
  for (const records of [
    [{ type: 'MX', value: [mx, mx] }],
    [
      { type: 'MX', value: [mx] },
      { type: 'MX', value: [mx] },
    ],
  ])
    assert.equal(recordArraySchema.safeParse(records).success, false);
  assert.equal(
    recordArraySchema.safeParse([{ type: 'MX', value: [mx, { ...mx, preference: 20 }] }]).success,
    true
  );
});
