-- Listing filters by merchant + status and pages newest-first by (created_at, id).
-- InnoDB secondary indexes end with the primary key, so these already cover the id tie-breaker.
ALTER TABLE virtual_accounts
  ADD KEY ix_virtual_accounts_merchant_status_created (merchant_id, status, created_at),
  ADD KEY ix_virtual_accounts_customer_created (merchant_customer_id, created_at),
  DROP KEY ix_virtual_accounts_customer;
