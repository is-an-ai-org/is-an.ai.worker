import { Context } from 'hono';
import { AppType } from '@/binding';
import { subdomains, type Subdomain } from '@drizzle/schema/domain';
import { AppError, ErrorCode } from '@utils/error';
import { Github } from '@/utils/github/github';
import { getBaseSubdomain, isVendorSubdomain } from '@/utils/vendor';
import { deleteVendorRecords } from '@/utils/vendor-records';

/**
 * Find vendor records (_{vendor}.{base}) whose base subdomain no longer exists.
 * They were left behind when a base was deleted before deletes cascaded.
 *
 * POST /admin/cleanup-orphan-vendors          → dry run, lists orphans
 * POST /admin/cleanup-orphan-vendors?apply=1  → deletes them (records repo + DB)
 * Headers: X-Admin-Key: {ADMIN_API_KEY}
 */
export async function handleCleanupOrphanVendors(c: Context<AppType>): Promise<Response> {
  const adminKey = c.req.header('X-Admin-Key');
  if (!adminKey || adminKey !== c.env.ADMIN_API_KEY) {
    throw new AppError(401, ErrorCode.UNAUTHORIZED, 'Invalid admin key');
  }

  const db = c.get('db');
  const all: Subdomain[] = await db.select().from(subdomains).all();

  const bases = new Set(
    all.filter((s) => !isVendorSubdomain(s.name)).map((s) => s.name.toLowerCase())
  );
  const orphans = all.filter((s) => {
    if (!isVendorSubdomain(s.name)) return false;
    const base = getBaseSubdomain(s.name);
    return !base || !bases.has(base);
  });

  if (c.req.query('apply') !== '1') {
    return c.json({
      applied: false,
      orphans: orphans.map((s) => ({ name: s.name, ownerId: s.ownerId })),
    });
  }

  const githubToken = await Github.createTokenforGitHubApp(
    c.env.GITHUB_APP_SECRET,
    c.env.GITHUB_APP_CLIENT_ID,
    c.env.GITHUB_APP_INSTALLATION_ID
  );
  const deleted = await deleteVendorRecords(db, orphans, githubToken);
  return c.json({ applied: true, deleted });
}
