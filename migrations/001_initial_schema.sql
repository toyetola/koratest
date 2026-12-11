-- All timestamps are UTC (the app connects with timezone 'Z').

CREATE TABLE merchants (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id   CHAR(26)        NOT NULL,
  name        VARCHAR(200)    NOT NULL,
  status      ENUM('ACTIVE','SUSPENDED') NOT NULL DEFAULT 'ACTIVE',
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_merchants_public_id (public_id)
) ENGINE=InnoDB;

CREATE TABLE merchant_api_keys (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  merchant_id BIGINT UNSIGNED NOT NULL,
  key_hash    CHAR(64)        NOT NULL,
  key_prefix  VARCHAR(16)     NOT NULL,
  revoked_at  DATETIME(3)     NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_merchant_api_keys_key_hash (key_hash),
  KEY ix_merchant_api_keys_merchant (merchant_id),
  CONSTRAINT fk_merchant_api_keys_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id)
) ENGINE=InnoDB;

CREATE TABLE merchant_customers (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  merchant_id          BIGINT UNSIGNED NOT NULL,
  external_customer_id VARCHAR(64)     NOT NULL,
  created_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_merchant_customers_external (merchant_id, external_customer_id),
  CONSTRAINT fk_merchant_customers_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id)
) ENGINE=InnoDB;

-- Single-row-per-name sequence. Serials are handed out once and never reused.
CREATE TABLE id_sequences (
  name       VARCHAR(64)     NOT NULL,
  next_value BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (name)
) ENGINE=InnoDB;

INSERT INTO id_sequences (name, next_value) VALUES ('virtual_account_serial', 0);

-- Every account number ever drawn, including ones the bank rejected (burned, never reused).
CREATE TABLE account_number_allocations (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id            CHAR(26)        NOT NULL,
  merchant_id          BIGINT UNSIGNED NOT NULL,
  merchant_customer_id BIGINT UNSIGNED NOT NULL,
  account_number       CHAR(10)        NOT NULL,
  bank_code            VARCHAR(6)      NOT NULL,
  status               ENUM('PENDING','CONFIRMED','FAILED') NOT NULL DEFAULT 'PENDING',
  idempotency_key      VARCHAR(64)     NOT NULL,
  request_fingerprint  CHAR(64)        NOT NULL,
  failure_code         VARCHAR(64)     NULL,
  lease_expires_at     DATETIME(3)     NOT NULL,
  attempts             INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_allocations_public_id (public_id),
  UNIQUE KEY uq_allocations_account_number (account_number),
  UNIQUE KEY uq_allocations_idempotency (merchant_id, idempotency_key),
  CONSTRAINT chk_allocations_account_number CHECK (account_number REGEXP '^[0-9]{10}$'),
  CONSTRAINT fk_allocations_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id),
  CONSTRAINT fk_allocations_customer FOREIGN KEY (merchant_customer_id) REFERENCES merchant_customers (id)
) ENGINE=InnoDB;

-- Bank-confirmed accounts only.
CREATE TABLE virtual_accounts (
  id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  public_id            CHAR(26)        NOT NULL,
  merchant_id          BIGINT UNSIGNED NOT NULL,
  merchant_customer_id BIGINT UNSIGNED NOT NULL,
  allocation_id        BIGINT UNSIGNED NOT NULL,
  account_number       CHAR(10)        NOT NULL,
  bank_code            VARCHAR(6)      NOT NULL,
  status               ENUM('ISSUED','FUNDED','SETTLED','CLOSED') NOT NULL DEFAULT 'ISSUED',
  partner_reference    VARCHAR(128)    NULL,
  created_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_virtual_accounts_public_id (public_id),
  UNIQUE KEY uq_virtual_accounts_account_number (account_number),
  UNIQUE KEY uq_virtual_accounts_allocation (allocation_id),
  KEY ix_virtual_accounts_merchant_created (merchant_id, created_at),
  KEY ix_virtual_accounts_customer (merchant_customer_id),
  CONSTRAINT fk_virtual_accounts_merchant FOREIGN KEY (merchant_id) REFERENCES merchants (id),
  CONSTRAINT fk_virtual_accounts_customer FOREIGN KEY (merchant_customer_id) REFERENCES merchant_customers (id),
  CONSTRAINT fk_virtual_accounts_allocation FOREIGN KEY (allocation_id) REFERENCES account_number_allocations (id)
) ENGINE=InnoDB;
