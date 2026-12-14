import { and, sql } from 'drizzle-orm';
import { DrizzleD1Database } from 'drizzle-orm/d1';
import { subdomains, type Subdomain } from '@drizzle/schema/domain';
import { Github } from '@/utils/github/github';
import { getBaseSubdomain, isVendorSubdomain } from '@/utils/vendor';

/**
 * Vendor records (_{vendor}.{base}) do not count toward the per-user domain
 * limit, so they get their own limit per base subdomain.
 */
export const MAX_VENDOR_RECORDS_PER_SUBDOMAIN = 10;

/** Vendor records whose base subdomain is exactly `baseName`. */
export const findVendorRecordsOf = async (
  db: DrizzleD1Database,
  baseName: string
): Promise<Subdomain[]> => {
  const base = baseName.toLowerCase();
  // `_` is a LIKE wildcard, so test the first character with substr instead.
  const candidates = await db
    .select()
    .from(subdomains)
    .where(
      and(
        sql`substr(${subdomains.name}, 1, 1) = '_'`,
        sql`lower(${subdomains.name}) like ${'%.' + base}`
      )
    )
    .all();
  return candidates.filter((s) => getBaseSubdomain(s.name) === base);
};

/**
 * Delete vendor records from the records repo and the DB.
 *
 * A vendor record proves control of its base subdomain (ACME challenges,
 * GitHub Pages verification, ...). One left behind after the base is deleted
 * would let the previous owner keep proving control of the name after someone
 * else registers it.
 */
export const deleteVendorRecords = async (
  db: DrizzleD1Database,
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
    await db.delete(subdomains).where(sql`${subdomains.id} = ${record.id}`);
    deleted.push(record.name);
  }
  return deleted;
};

/** Delete every vendor record under `baseName`. */
export const deleteVendorRecordsOf = async (
  db: DrizzleD1Database,
  baseName: string,
  githubToken: string
): Promise<string[]> => {
  if (isVendorSubdomain(baseName)) return [];
  return deleteVendorRecords(db, await findVendorRecordsOf(db, baseName), githubToken);
};
