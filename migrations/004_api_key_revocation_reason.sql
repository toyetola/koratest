-- Why a key was revoked (e.g. "leaked in a public repo"), for the audit trail.
ALTER TABLE merchant_api_keys
  ADD COLUMN revocation_reason VARCHAR(255) NULL AFTER revoked_at;
