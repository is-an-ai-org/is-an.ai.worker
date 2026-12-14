import { Context } from 'hono';
import { AppType } from '@/binding';
import { nanoid } from 'nanoid';
import { AppError, ErrorCode } from '@utils/error';
import { Github } from '@/utils/github/github';
import { getGithubAppToken } from '@/utils/github/app-token';
import { prepareNameForNewOwner } from '@/utils/subdomain-lifecycle';
import { GithubSubDomain, Record, recordArraySchema } from '@/utils/github/github.dto';
import { z } from 'zod';
import { validateSubdomainName } from '@/utils/subdomain';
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
  ownerId: string;
}

// Zod Schemas
export const createSubdomainRequestSchema = z.object({
  subdomainName: z.string(),
  description: z.string(),
  record: recordArraySchema,
});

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

  const { isValid, error, isVendor } = validateSubdomainName(subdomainName);

  if (!isValid && error) {
    throw new AppError(400, ErrorCode.INVALID_SUBDOMAIN_NAME, error);
  }

  // This handler does not check that the caller owns the base subdomain, so a
  // vendor record created here could be attached to someone else's name.
  if (isVendor) {
    throw new AppError(
      400,
      ErrorCode.INVALID_SUBDOMAIN_NAME,
      'Vendor verification subdomains must be created with POST /v3/domain'
    );
  }

  const userDomains = await db.findSubdomainsByOwner(user.userId);

  await assertSubdomainLimit(db, user.userId, userDomains.length);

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
    ownerId: user.userId,
  };

  return c.json(response);
}
