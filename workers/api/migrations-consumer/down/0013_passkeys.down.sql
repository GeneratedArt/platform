DROP INDEX IF EXISTS idx_auth_challenges_expires;
DROP TABLE IF EXISTS auth_challenges;
DROP INDEX IF EXISTS idx_passkey_credentials_account;
DROP TABLE IF EXISTS passkey_credentials;
DELETE FROM identities WHERE type = 'passkey';
