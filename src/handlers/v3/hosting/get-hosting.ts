import { hostingStatus, sitePages, sitePrefix } from '@/utils/hosting';
import { Context } from 'hono';
import { AppType } from '@/binding';
import { AppError, ErrorCode } from '@utils/error';

async function ownedSite(c: Context<AppType>) {
  const name = c.req.param('name');
  const db = c.get('db');
  const user = c.get('user');

  if (!user) {
    throw new AppError(401, ErrorCode.UNAUTHORIZED, 'Authentication required');
  }

  // The name index can still refer to the previous owner after a transfer.
  const indexed = await db.findSubdomainByName(name);
  const existingSubdomain = indexed && (await db.findSubdomainById(indexed.id));

  if (!existingSubdomain || existingSubdomain.name.toLowerCase() !== name.toLowerCase()) {
    throw new AppError(404, ErrorCode.HOSTING_NOT_FOUND, 'Hosting not found');
  }

  if (existingSubdomain.ownerId !== user.userId) {
    throw new AppError(403, ErrorCode.FORBIDDEN, "You don't have permission to view this hosting");
  }

  return existingSubdomain;
}

export async function handleGetHosting(c: Context<AppType>): Promise<Response> {
  const site = await ownedSite(c);
  return c.json(await hostingStatus(c.get('storage'), site));
}

const DOWNLOAD_TTL_SECONDS = 300;
const METADATA_BATCH_SIZE = 25;

export async function handleGetHostingFiles(c: Context<AppType>): Promise<Response> {
  const site = await ownedSite(c);
  const storage = c.get('storage');
  const prefix = sitePrefix(site.name);
  const files = [];
  for await (const objects of sitePages(storage, site.name)) {
    // S3 listing omits Content-Type. Bound the number of concurrent metadata requests.
    for (let i = 0; i < objects.length; i += METADATA_BATCH_SIZE) {
      const batch = objects.slice(i, i + METADATA_BATCH_SIZE);
      const downloads = await Promise.all(
        batch.map(async ({ key, size }) => ({
          path: key.slice(prefix.length),
          size,
          ...(await storage.getDownload(key, DOWNLOAD_TTL_SECONDS)),
        }))
      );
      files.push(...downloads);
    }
  }
  c.header('Cache-Control', 'private, no-store');
  return c.json({ files });
}
