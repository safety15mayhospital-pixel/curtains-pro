PRAGMA foreign_keys = ON;

-- Commercial licensing: trial, lifetime purchase, or recurring subscription.
ALTER TABLE tenants ADD COLUMN license_type TEXT NOT NULL DEFAULT 'TRIAL';
ALTER TABLE tenants ADD COLUMN plan_code TEXT NOT NULL DEFAULT 'starter';
ALTER TABLE tenants ADD COLUMN subscription_started_at TEXT;
ALTER TABLE tenants ADD COLUMN subscription_expires_at TEXT;
ALTER TABLE tenants ADD COLUMN max_branches INTEGER NOT NULL DEFAULT 1;
UPDATE tenants SET license_type = CASE WHEN activated_at IS NOT NULL THEN 'LIFETIME' ELSE 'TRIAL' END;

-- Each customer starts with one main branch. Existing data is preserved in that branch.
CREATE TABLE branches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_code TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  is_main INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, branch_code)
);
CREATE INDEX idx_branches_tenant ON branches(tenant_id, status);

CREATE TABLE branch_data (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(tenant_id, branch_id)
);

ALTER TABLE sessions ADD COLUMN branch_id TEXT REFERENCES branches(id);
ALTER TABLE backups ADD COLUMN branch_id TEXT REFERENCES branches(id);

INSERT INTO branches(id, tenant_id, branch_code, branch_name, status, is_main, created_at)
SELECT lower(hex(randomblob(16))), id, 'main', store_name, 'ACTIVE', 1, created_at
FROM tenants;

INSERT INTO branch_data(tenant_id, branch_id, data_json, revision, updated_at)
SELECT td.tenant_id, b.id, td.data_json, td.revision, td.updated_at
FROM tenant_data td
JOIN branches b ON b.tenant_id = td.tenant_id AND b.is_main = 1;

UPDATE sessions
SET branch_id = (SELECT b.id FROM branches b WHERE b.tenant_id = sessions.tenant_id AND b.is_main = 1);

UPDATE backups
SET branch_id = (SELECT b.id FROM branches b WHERE b.tenant_id = backups.tenant_id AND b.is_main = 1);
