# Virtual Accounts API

Merchants create virtual accounts so their customers can pay them. Each account gets a 10-digit account number that is unique for the life of the system. The number is registered with a partner bank, and the bank confirms it before we respond.

Node.js + TypeScript, MySQL.

## Run

```bash
cp .env.example .env
docker compose up -d --wait
npm install && npm run migrate
npm run merchant:create -- "Acme"   # prints the merchant's API key once
npm run dev
```

## Endpoints

### `POST /api/v1/virtual-accounts`

Creates a virtual account for one of the merchant's customers.

**Headers**

- `Authorization: Bearer <api key>`: identifies the merchant.
- `Idempotency-Key: <string>`: required. Sending the same key again returns the same result instead of creating a second account.

**Body**

```json
{ "customerId": "cust-42" }
```

**Response `201`** (`200` when it is a replay of an earlier request with the same Idempotency-Key)

```json
{
  "id": "01M9JVV14T4417KEM9EK2RGBB3",
  "accountNumber": "0167885770",
  "bankCode": "000014",
  "status": "ISSUED",
  "customerId": "cust-42",
  "createdAt": "2026-12-11T15:34:08.793Z"
}
```

**Errors.** Body: `{ "error": { "code", "message", "requestId" } }`

| Status | Code                           | Meaning                                                        |
| ------ | ------------------------------ | -------------------------------------------------------------- |
| 400    | `VALIDATION_ERROR`             | Invalid body or missing Idempotency-Key                        |
| 401    | `UNAUTHENTICATED`              | Missing, invalid, revoked or expired API key                   |
| 409    | `UNUSED_ACCOUNT_LIMIT_REACHED` | The customer already has the maximum number of unused accounts |
| 409    | `REQUEST_IN_PROGRESS`          | The same Idempotency-Key is still being processed              |
| 422    | `IDEMPOTENCY_KEY_REUSED`       | The same Idempotency-Key was sent with a different body        |
| 502    | `PARTNER_REJECTED`             | The bank refused the account. Use a new key to try again.      |
| 503    | `PARTNER_UNAVAILABLE`          | The bank did not answer. Retry with the **same** key.          |

### `GET /api/v1/virtual-accounts`

Lists the calling merchant's accounts, newest first. All filters are optional and can be combined.

| Query           | Example                | Meaning                                       |
| --------------- | ---------------------- | --------------------------------------------- |
| `status`        | `ISSUED,FUNDED`        | One or more statuses                          |
| `customerId`    | `cust-42`              | Accounts of one customer                      |
| `accountNumber` | `0167885770`           | Exact account number                          |
| `createdFrom`   | `2026-12-01T00:00:00Z` | Created at or after (ISO 8601)                |
| `createdTo`     | `2026-12-31T00:00:00Z` | Created before (ISO 8601)                     |
| `limit`         | `50`                   | Page size: default 20, max 100 (configurable) |
| `cursor`        | from `nextCursor`      | Next page                                     |

```json
{
  "data": [{ "id": "…", "accountNumber": "…", "status": "ISSUED", "customerId": "…", "…": "…" }],
  "pagination": { "limit": 20, "hasMore": true, "nextCursor": "eyJ0Ijoi…" }
}
```

To get the next page, repeat the request with `cursor=<nextCursor>`. When `nextCursor` is `null`, you have the last page. Unknown parameters or invalid values return `400`.

### `GET /api/v1/virtual-accounts/:id`

Returns the account in the same shape as above. It only returns accounts created by the calling merchant. Any other ID returns `404 VIRTUAL_ACCOUNT_NOT_FOUND`, so a merchant can't tell whether another merchant's account exists.

## Business logic

### Account number

`accountNumber = 9-digit number + 1 NUBAN check digit`

1. A database sequence hands out the next serial. A serial is never handed out twice.
2. A keyed scrambler (a Feistel cipher) turns the serial into a 9-digit number. Each serial maps to exactly one number, so numbers never repeat, but they don't look sequential and can't be guessed.
3. The 10th digit is the CBN NUBAN check digit, computed with the partner bank's code (`PARTNER_BANK_CODE`).
4. A unique index on the account number is the final guarantee.

Every number ever drawn is recorded, including numbers the bank rejected, so **a number is never reused**.

> Never change `ACCOUNT_NUMBER_PERMUTATION_KEY` or `PARTNER_BANK_CODE` once accounts exist.

### Creating an account

1. **Check the Idempotency-Key.** If the key was used before, return the stored result: the account, the bank's rejection, or "in progress".
2. **Check the limit.** A customer may have at most `MAX_UNUSED_VIRTUAL_ACCOUNTS_PER_CUSTOMER` unused accounts (default `1`). Unused means the account is still `ISSUED`, or its bank registration hasn't finished. Over the limit returns `409`, and no number is drawn.
3. **Reserve a number.** It is saved as `PENDING`.
4. **Call the partner bank.** Register the number, then call confirm.
5. **Record the outcome.**
   - Confirmed: the account is created as `ISSUED` and the response is `201`.
   - Rejected: the number is marked `FAILED` and burned, and the response is `502`.
   - No answer: the number stays `PENDING` and the response is `503`. A retry with the same key reuses the **same** number, so one request never registers two numbers at the bank.

No bank call is made inside a database transaction.

### Account statuses

`ISSUED → FUNDED → SETTLED → CLOSED`

Only bank-confirmed accounts appear in `virtual_accounts`. Today every account stays `ISSUED`: nothing sets `FUNDED` yet, because the handler for the bank's payment notification hasn't been built.

### Authentication

- API keys are stored only as hashes.
- A merchant can have several active keys.
- `npm run merchant:rotate-key -- <merchantId>` issues a new key. The old key keeps working for `API_KEY_ROTATION_GRACE_HOURS` (default 24). Add `--immediate` to stop the old key at once, e.g. after a leak.
- `npm run merchant:revoke-key -- <merchantId> <keyPrefix> [--reason "why"]` revokes one key at once. The merchant's other keys keep working. `npm run merchant:list-keys -- <merchantId>` shows each key's prefix and state.

## Data model

| Table                        | Holds                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| `merchants`                  | Merchants                                                                             |
| `merchant_api_keys`          | Hashed API keys, with expiry and revocation                                           |
| `merchant_customers`         | The merchant's customers (`customerId` is unique per merchant)                        |
| `account_number_allocations` | Every number ever drawn: `PENDING` / `CONFIRMED` / `FAILED`, plus the Idempotency-Key |
| `virtual_accounts`           | Bank-confirmed accounts: `ISSUED` / `FUNDED` / `SETTLED` / `CLOSED`                   |

## Partner bank

There is no bank spec yet. `PARTNER_BANK_MODE=sandbox` uses a built-in fake bank, where customer IDs starting with `sandbox_reject` or `sandbox_unavailable` trigger the 502 and 503 paths. The real HTTP client in `src/adapters/partnerBank/HttpPartnerBankClient.ts` uses placeholder endpoints until the bank's spec is available.
