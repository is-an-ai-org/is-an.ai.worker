import { Context } from 'hono';
import { AppType } from '@/binding';
import { nanoid } from 'nanoid';
import { AppError, ErrorCode } from '@utils/error';
import { Github } from '@/utils/github/github';
import {
  MAX_VENDOR_RECORDS_PER_SUBDOMAIN,
  findVendorRecordsOf,
  prepareNameForNewOwner,
} from '@/utils/subdomain-lifecycle';
import { GithubSubDomain, Record, recordArraySchema } from '@/utils/github/github.dto';
import { z } from 'zod';
import { validateSubdomainName } from '@/utils/subdomain';
import { validateVendorRecords } from '@/utils/vendor';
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

  const githubToken = await Github.createTokenforGitHubApp(
    c.env.GITHUB_APP_SECRET,
    c.env.GITHUB_APP_CLIENT_ID,
    c.env.GITHUB_APP_INSTALLATION_ID
  );

  if (!user) {
    throw new AppError(401, ErrorCode.UNAUTHORIZED, 'Authentication required');
  }

  const validationResult = validateSubdomainName(subdomainName);

  if (!validationResult.isValid && validationResult.error) {
    throw new AppError(400, ErrorCode.INVALID_SUBDOMAIN_NAME, validationResult.error);
  }

  const existingSubdomain = await db.findSubdomainByName(subdomainName);

  if (existingSubdomain) {
    throw new AppError(400, ErrorCode.SUBDOMAIN_ALREADY_EXISTS, 'Subdomain already exists');
  }

  // Vendor subdomain (_{vendor}.{base}): validate TXT-only and check base subdomain ownership
  if (validationResult.isVendor && validationResult.baseSubdomain) {
    const vendorRecordValidation = validateVendorRecords(record);
    if (!vendorRecordValidation.isValid) {
      throw new AppError(400, ErrorCode.INVALID_SUBDOMAIN_NAME, vendorRecordValidation.error!);
    }

    const baseSubdomainRecord = await db.findSubdomainByName(validationResult.baseSubdomain);

    if (!baseSubdomainRecord) {
      throw new AppError(
        400,
        ErrorCode.SUBDOMAIN_NOT_FOUND,
        `Base subdomain '${validationResult.baseSubdomain}' does not exist. You must register the base subdomain first.`
      );
    }

    if (baseSubdomainRecord.ownerId !== user.userId) {
      throw new AppError(
        403,
        ErrorCode.FORBIDDEN,
        `You don't have permission to create vendor verification for '${validationResult.baseSubdomain}'.`
      );
    }

    const vendorRecords = await findVendorRecordsOf(db, validationResult.baseSubdomain);
    if (vendorRecords.length >= MAX_VENDOR_RECORDS_PER_SUBDOMAIN) {
      throw new AppError(
        400,
        ErrorCode.MAX_SUBDOMAIN_REACHED,
        `'${validationResult.baseSubdomain}' has reached the maximum number of vendor records (${MAX_VENDOR_RECORDS_PER_SUBDOMAIN})`
      );
    }
  }

  if (!validationResult.isVendor) {
    const userDomains = await db.findSubdomainsByOwner(user.userId);
    const regularDomains = userDomains.filter((d) => !d.name.startsWith('_'));
    await assertSubdomainLimit(db, user.userId, regularDomains.length);
  }

  const subDomain: GithubSubDomain = {
    description:
      description ||
      (validationResult.isVendor
        ? `${validationResult.vendorName} verification for ${validationResult.baseSubdomain}`
        : ''),
    owner: {
      github_username: user.userId,
      email: user.name + '@noreply.com',
    },
    record: record,
  };

  if (!validationResult.isVendor) {
    await prepareNameForNewOwner(db, c.get('storage'), subdomainName, githubToken);
  }

  await Github.createDomainDeterminationContent(subdomainName, subDomain, githubToken);

  const subdomain = await db.createSubdomain({
    id: nanoid(),
    name: subdomainName,
    description: subDomain.description,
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
