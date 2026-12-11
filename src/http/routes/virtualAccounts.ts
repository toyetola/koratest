import { Router, type Response } from 'express';
import { z } from 'zod';
import type { AuthenticatedMerchant } from '../../domain/merchant.js';
import { UnauthenticatedError, ValidationError } from '../../domain/errors.js';
import { VirtualAccountStatus, type VirtualAccount } from '../../domain/virtualAccount.js';
import type { VirtualAccountService } from '../../services/VirtualAccountService.js';

const createBodySchema = z.strictObject({
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9._:-]+$/, 'may only contain letters, digits and . _ : -'),
});
const idempotencyKeySchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._:-]+$/, 'Idempotency-Key may only contain letters, digits and . _ : -');
const ulidSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const MAX_CURSOR_LENGTH = 200;

export interface PaginationSettings {
  defaultLimit: number;
  maxLimit: number;
}

/** Accepts `status=ISSUED,FUNDED` as well as repeated `status=ISSUED&status=FUNDED`. */
const statusListSchema = z.preprocess(
  (value) => (Array.isArray(value) ? value.join(',') : value),
  z
    .string()
    .transform((value) => value.split(',').map((status) => status.trim().toUpperCase()))
    .pipe(z.array(z.enum(Object.values(VirtualAccountStatus))).min(1)),
);

function listQuerySchema(pagination: PaginationSettings) {
  return z
    .strictObject({
      status: statusListSchema.optional(),
      customerId: createBodySchema.shape.customerId.optional(),
      accountNumber: z
        .string()
        .regex(/^\d{10}$/, 'must be 10 digits')
        .optional(),
      createdFrom: z.iso.datetime({ offset: true }).pipe(z.coerce.date()).optional(),
      createdTo: z.iso.datetime({ offset: true }).pipe(z.coerce.date()).optional(),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(pagination.maxLimit)
        .default(pagination.defaultLimit),
      cursor: z.string().min(1).max(MAX_CURSOR_LENGTH).optional(),
    })
    .refine((q) => !q.createdFrom || !q.createdTo || q.createdFrom < q.createdTo, {
      message: 'createdFrom must be before createdTo',
      path: ['createdFrom'],
    });
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError('Invalid request', {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

function requireMerchant(res: Response): AuthenticatedMerchant {
  const merchant = res.locals.merchant;
  if (!merchant) throw new UnauthenticatedError();
  return merchant;
}

function toResponse(account: VirtualAccount) {
  return {
    id: account.id,
    accountNumber: account.accountNumber,
    bankCode: account.bankCode,
    status: account.status,
    customerId: account.customerId,
    createdAt: account.createdAt.toISOString(),
  };
}

export function virtualAccountsRouter(
  service: VirtualAccountService,
  pagination: PaginationSettings,
): Router {
  const router = Router();
  const listSchema = listQuerySchema(pagination);

  router.get('/', async (req, res) => {
    const merchant = requireMerchant(res);
    const { limit, cursor, status, ...filters } = parse(listSchema, req.query);
    const page = await service.list(
      merchant.id,
      { ...filters, statuses: status },
      { limit, cursor },
    );
    res.json({
      data: page.accounts.map(toResponse),
      pagination: { limit, hasMore: page.nextCursor !== null, nextCursor: page.nextCursor },
    });
  });

  router.post('/', async (req, res) => {
    const merchant = requireMerchant(res);
    const idempotencyKey = parse(idempotencyKeySchema, req.header('idempotency-key'));
    const body = parse(createBodySchema, req.body ?? {});
    const result = await service.provision({
      merchantId: merchant.id,
      customerId: body.customerId,
      idempotencyKey,
    });
    if (!result.created) res.setHeader('Idempotent-Replayed', 'true');
    res.status(result.created ? 201 : 200).json(toResponse(result.account));
  });

  router.get('/:id', async (req, res) => {
    const merchant = requireMerchant(res);
    const parsed = ulidSchema.safeParse(req.params.id);
    // A malformed id can't belong to the merchant; answer exactly like an unknown one.
    const account = await service.getById(merchant.id, parsed.success ? parsed.data : '');
    res.json(toResponse(account));
  });

  return router;
}
