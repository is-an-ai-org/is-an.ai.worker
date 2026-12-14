import { Context } from 'hono';
import { AppType } from '@/binding';
import { nanoid } from 'nanoid';
import { AppError, ErrorCode } from '@utils/error';
import { Github } from '@/utils/github/github';
import { getGithubAppToken } from '@/utils/github/app-token';
import { GithubSubDomain, Record, recordArraySchema } from '@/utils/github/github.dto';
import { z } from 'zod';
import { blackListedSubdomainRegexes, isReservedSubdomain } from '@/utils/blacklist';
import { prepareNameForNewOwner } from '@/utils/subdomain-lifecycle';
import { assertSubdomainLimit } from '@/utils/subdomain-limit';

interface CreateSubdomainRequest {
  subdomainName: string;
  description: string;
  record: Record[];
}

interface CreateSubdomainResponse {
  subdomainId: string;
  subdomainName: string;
  description: string;
  record: Record[];
  ownerId: string | null;
}

// Zod Schemas
export const createSubdomainRequestSchema = z.object({
  subdomainName: z.string(),
  description: z.string(),
  record: recordArraySchema,
});

/**
 * @deprecated 더 이상 사용되지 않습니다. v2 엔드포인트를 사용하세요.
 */
export async function handleCreateSubdomain(c: Context<AppType>): Promise<Response> {
  const { subdomainName, description, record } = await c.req.json<CreateSubdomainRequest>();

  const db = c.get('db');
  const user = c.get('user');

  const githubToken = await getGithubAppToken(c.env);

  if (!user) {
    throw new AppError(401, ErrorCode.UNAUTHORIZED, 'Authentication required');
  }

  const existingSubdomain = await db.findSubdomainByName(subdomainName);

  if (existingSubdomain) {
    throw new AppError(400, ErrorCode.SUBDOMAIN_ALREADY_EXISTS, 'Subdomain already exists');
  }

  if (
    isReservedSubdomain(subdomainName) ||
    blackListedSubdomainRegexes.some((regex) => regex.test(subdomainName))
  ) {
    throw new AppError(
      400,
      ErrorCode.INVALID_SUBDOMAIN_NAME,
      'Subdomain name is not allowed, because it used for a reserved purpose'
    );
  }

  const userDomainCount = await db.countSubdomainsByOwner(user.userId);

  await assertSubdomainLimit(db, user.userId, userDomainCount);

  const subDomain: GithubSubDomain = {
    description: description,
    owner: {
      github_username: user.userId,
      email: user.name + '@noreply.com',
    },
    record: record,
  };

  await prepareNameForNewOwner(db, c.get('storage'), subdomainName, githubToken);

  await Github.createDomainDeterminationContent(subdomainName, subDomain, githubToken);

  const subdomain = await db.createSubdomain({
    id: nanoid(),
    name: subdomainName,
    description: description,
    record: JSON.stringify(record),
    ownerId: user.userId,
  });

  const response: CreateSubdomainResponse = {
    subdomainId: subdomain.id,
    subdomainName: subdomain.name,
    description: subdomain.description,
    record: JSON.parse(subdomain.record),
    ownerId: subdomain.ownerId,
  };

  return c.json(response);
}
