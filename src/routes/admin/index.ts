import { Hono } from 'hono';
import { AppType } from '@/binding';
import { handleSyncRecords } from '@/handlers/admin/sync-records';
import { handleDomainCount } from '@/handlers/admin/domain-count';
import { handleUpdateAccountTier } from '@/handlers/admin/update-account-tier';
import { handleCleanupOrphanVendors } from '@/handlers/admin/cleanup-orphan-vendors';

const admin = new Hono<AppType>();

admin.post('/sync-records', handleSyncRecords);
admin.get('/domain-count', handleDomainCount);
admin.put('/users/:userId/tier', handleUpdateAccountTier);
admin.post('/cleanup-orphan-vendors', handleCleanupOrphanVendors);

export { admin };
