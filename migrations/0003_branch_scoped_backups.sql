DROP INDEX IF EXISTS idx_backups_tenant_name;
CREATE UNIQUE INDEX IF NOT EXISTS idx_backups_tenant_branch_name
ON backups(tenant_id, branch_id, backup_name);
