-- Rollback script for V3.0 additions (run only with explicit DBA approval)
DROP TABLE IF EXISTS sample_data_batches;
DROP TABLE IF EXISTS user_preferences;
DROP TABLE IF EXISTS organization_preferences;
DROP TABLE IF EXISTS organization_verifications;
DROP TABLE IF EXISTS organization_invitations;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS email_otps;
DROP TABLE IF EXISTS login_attempts;
