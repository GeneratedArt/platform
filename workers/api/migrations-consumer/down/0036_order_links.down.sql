-- Prefer revocation (UPDATE order_links SET revoked_at = ...) unless empty:
-- after this every mailed status link is dead for good.
DROP TABLE IF EXISTS order_mail;
DROP TABLE IF EXISTS order_grants;
DROP TABLE IF EXISTS order_access_sessions;
DROP TABLE IF EXISTS order_links;
