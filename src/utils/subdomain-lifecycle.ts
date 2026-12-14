import type { IDatabase, IObjectStorage, Subdomain } from '@/adapters/types';
import { AppError, ErrorCode } from '@/utils/error';
import { Github } from '@/utils/github/github';
import { getBaseSubdomain, isVendorSubdomain } from '@/utils/vendor';

/**
 * Vendor records (_{vendor}.{base}) do not count toward the per-user domain
 * limit, so they get their own limit per base subdomain.
 */
export const MAX_VENDOR_RECORDS_PER_SUBDOMAIN = 10;

/** Vendor records whose base subdomain is exactly `baseName`. */
export const findVendorRecordsOf = async (
  db: IDatabase,
  baseName: string
): Promise<Subdomain[]> => {
  const base = baseName.toLowerCase();
  const all = await db.findAllSubdomains();
  return all.filter((s) => isVendorSubdomain(s.name) && getBaseSubdomain(s.name) === base);
};

/**
 * Delete vendor records from the records repo and the database.
 *
 * A vendor record proves control of its base subdomain (ACME challenges,
 * GitHub Pages verification, ...). One left behind after the base is deleted
 * would let the previous owner keep proving control of the name after someone
 * else registers it.
 */
export const deleteVendorRecords = async (
  db: IDatabase,
  records: Subdomain[],
  githubToken: string
): Promise<string[]> => {
  const deleted: string[] = [];
  for (const record of records) {
    if (!isVendorSubdomain(record.name)) continue;
    const content = await Github.getDomainDeterminationContent(record.name, githubToken);
    if (content) {
      await Github.deleteDomainDeterminationContent(record.name, githubToken, content.sha);
    }
    await db.deleteSubdomainById(record.id);
    deleted.push(record.name);
  }
  return deleted;
};

/** Delete every vendor record under `baseName`. */
export const deleteVendorRecordsOf = async (
  db: IDatabase,
  baseName: string,
  githubToken: string
): Promise<string[]> => {
  if (isVendorSubdomain(baseName)) return [];
  return deleteVendorRecords(db, await findVendorRecordsOf(db, baseName), githubToken);
};

/** Delete every object under `prefix`. */
export const deleteStoragePrefix = async (
  storage: IObjectStorage,
  prefix: string
): Promise<void> => {
  let cursor: string | undefined;
  do {
    const listed = await storage.list({ prefix, cursor });
    if (listed.objects.length > 0) {
      await Promise.all(listed.objects.map((obj) => storage.delete(obj.key)));
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);
};

/**
 * Delete the hosted site files of `name`. Uploads use the name as given, and
 * the edge serves the lowercase host, so both prefixes are cleared.
 */
export const deleteSiteFiles = async (storage: IObjectStorage, name: string): Promise<void> => {
  for (const prefix of new Set([`sites/${name}/`, `sites/${name.toLowerCase()}/`])) {
    await deleteStoragePrefix(storage, prefix);
  }
};

/**
 * Reject a name that the database does not know but the records repo still
 * publishes. Its DNS keeps resolving (for hosting, to the shared CloudFront
 * distribution), so handing it to a new owner would let them serve content on
 * a name whose record they never created.
 */
export const assertNotPublishedInRepo = async (
  name: string,
  githubToken: string
): Promise<void> => {
  const content = await Github.getDomainDeterminationContent(name, githubToken);
  if (content) {
    throw new AppError(
      409,
      ErrorCode.SUBDOMAIN_ALREADY_EXISTS,
      'Subdomain is still published in the records repository'
    );
  }
};

/**
 * Prepare a name nobody owns in the database for a new owner: it must not be
 * published in the records repo, and state left by a previous owner (vendor
 * records, hosted files) is removed.
 */
export const prepareNameForNewOwner = async (
  db: IDatabase,
  storage: IObjectStorage | undefined,
  name: string,
  githubToken: string
): Promise<void> => {
  await assertNotPublishedInRepo(name, githubToken);
  await deleteVendorRecordsOf(db, name, githubToken);
  if (storage) {
    await deleteSiteFiles(storage, name);
  }
};
