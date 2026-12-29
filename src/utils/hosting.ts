import type { HostingStats, IObjectStorage, Subdomain } from '@/adapters/types';

export const sitePrefix = (name: string) => `sites/${name.toLowerCase()}/`;

export async function* sitePages(storage: IObjectStorage, name: string) {
  const prefix = sitePrefix(name);
  let cursor: string | undefined;
  do {
    const page = await storage.list({ prefix, cursor });
    yield page.objects;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
}

export async function measureSite(storage: IObjectStorage, name: string): Promise<HostingStats> {
  let fileCount = 0;
  let totalSize = 0;
  for await (const objects of sitePages(storage, name)) {
    fileCount += objects.length;
    for (const object of objects) totalSize += object.size;
  }
  return { fileCount, totalSize };
}

export async function hostingStatus(storage: IObjectStorage, sub: Subdomain) {
  const stats = sub.hostingStats ?? (await measureSite(storage, sub.name));
  return {
    subdomain: sub.name,
    url: `https://${sub.name}.is-an.ai`,
    ...stats,
    lastDeployedAt: sub.updatedAt,
  };
}
