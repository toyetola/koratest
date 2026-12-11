-- Key rotation: a rotated key keeps working until expires_at (grace period), then stops.
-- revoked_at stays the explicit, immediate revocation (e.g. a leaked key).
ALTER TABLE merchant_api_keys
  ADD COLUMN expires_at DATETIME(3) NULL AFTER revoked_at,
  ADD KEY ix_merchant_api_keys_merchant_active (merchant_id, revoked_at);
