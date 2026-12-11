-- Supports counting a customer's unused (PENDING or still-ISSUED) accounts for the per-customer limit.
ALTER TABLE account_number_allocations
  ADD KEY ix_allocations_customer_status (merchant_customer_id, status);
