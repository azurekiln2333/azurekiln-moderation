CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE admin_users ADD COLUMN email TEXT;
ALTER TABLE admin_users ADD COLUMN email_lower TEXT;
ALTER TABLE admin_users ADD COLUMN oidc_issuer TEXT;
ALTER TABLE admin_users ADD COLUMN oidc_sub TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS admin_users_email_lower
  ON admin_users(email_lower) WHERE email_lower IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS admin_users_oidc_subject
  ON admin_users(oidc_issuer, oidc_sub) WHERE oidc_issuer IS NOT NULL AND oidc_sub IS NOT NULL;

ALTER TABLE oidc_settings ADD COLUMN provider_name TEXT NOT NULL DEFAULT 'AzureKiln SSO';
ALTER TABLE oidc_settings ADD COLUMN token_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic'
  CHECK (token_auth_method IN ('client_secret_basic', 'client_secret_post'));
ALTER TABLE oidc_settings ADD COLUMN require_admin_role INTEGER NOT NULL DEFAULT 0
  CHECK (require_admin_role IN (0, 1));
ALTER TABLE oidc_settings ADD COLUMN auto_provision INTEGER NOT NULL DEFAULT 0
  CHECK (auto_provision IN (0, 1));
ALTER TABLE oidc_settings ADD COLUMN default_role TEXT NOT NULL DEFAULT 'admin'
  CHECK (default_role IN ('super', 'admin', 'viewer'));
