import { Context } from 'hono';
import { AppType } from '@/binding';
import { nanoid } from 'nanoid';
import { AppError, ErrorCode } from '@utils/error';
import { Github } from '@/utils/github/github';
import { GithubSubDomain, Record as DNSRecord } from '@/utils/github/github.dto';
import { validateSubdomainName } from '@/utils/subdomain';
import { assertNotPublishedInRepo, deleteVendorRecordsOf } from '@/utils/subdomain-lifecycle';
import { assertSubdomainLimit } from '@/utils/subdomain-limit';

const HOSTING_WORKER_DOMAIN = 'd2t4ubtfjuejkc.cloudfront.net';

interface ConfirmRequest {
  files: { path: string; size: number }[];
}

export async function handleConfirmHosting(c: Context<AppType>): Promise<Response> {
  const name = c.req.param('name');
  const db = c.get('db');
  const user = c.get('user');

  if (!user) {
    throw new AppError(401, ErrorCode.UNAUTHORIZED, 'Authentication required');
  }

  if (!name) {
    throw new AppError(400, ErrorCode.INVALID_SUBDOMAIN_NAME, 'Subdomain name is required');
  }

  const body: ConfirmRequest = await c.req.json();
  const totalSize = body.files?.reduce((sum, f) => sum + (f.size || 0), 0) || 0;

  const existingSubdomain = await db.findSubdomainByName(name);
  const isUpdate = !!existingSubdomain;

  if (isUpdate) {
    if (existingSubdomain.ownerId !== user.userId) {
      throw new AppError(
        403,
        ErrorCode.FORBIDDEN,
        "You don't have permission to update this hosting"
      );
    }
    await db.updateSubdomain(name, {});
  } else {
    // confirm can be called without prepare, so it validates the name itself.
    const validationResult = validateSubdomainName(name);
    if (!validationResult.isValid && validationResult.error) {
      throw new AppError(400, ErrorCode.INVALID_SUBDOMAIN_NAME, validationResult.error);
    }
    if (validationResult.isVendor) {
      throw new AppError(
        400,
        ErrorCode.INVALID_SUBDOMAIN_NAME,
        'Vendor verification subdomains cannot host sites'
      );
    }

    const userDomains = await db.findSubdomainsByOwner(user.userId);
    const regularDomains = userDomains.filter((d) => !d.name.startsWith('_'));
    await assertSubdomainLimit(db, user.userId, regularDomains.length);

    const cnameRecord: DNSRecord[] = [{ type: 'CNAME' as const, value: HOSTING_WORKER_DOMAIN }];

    const githubToken = await Github.createTokenforGitHubApp(
      c.env.GITHUB_APP_SECRET,
      c.env.GITHUB_APP_CLIENT_ID,
      c.env.GITHUB_APP_INSTALLATION_ID
    );

    // Site files were uploaded after prepare, so only the record and vendor
    // records are checked here; prepare already cleared stale files.
    await assertNotPublishedInRepo(name, githubToken);
    await deleteVendorRecordsOf(db, name, githubToken);

    const subDomain: GithubSubDomain = {
      description: 'Static site hosting',
      owner: {
        github_username: user.userId,
        email: user.name + '@noreply.com',
      },
      record: cnameRecord,
    };

    await Github.createDomainDeterminationContent(name, subDomain, githubToken);

    await db.createSubdomain({
      id: nanoid(),
      name,
      description: 'Static site hosting',
      record: JSON.stringify(cnameRecord),
      ownerId: user.userId,
    });
  }

  return c.json(
    {
      subdomain: name,
      url: `https://${name}.is-an.ai`,
      fileCount: body.files?.length || 0,
      totalSize,
    },
    isUpdate ? 200 : 201
  );
}
