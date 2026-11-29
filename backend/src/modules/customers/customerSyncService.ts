import crypto from 'node:crypto';
import {
  CustomerMatchStatus,
  MatchCandidateStatus,
  OutboxEventStatus,
  Prisma,
  type Customer,
  type CustomerMatchCandidate,
  type OutboxEvent,
} from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { ZohoApiRequestError } from '../../lib/zohoHttpClient';
import { AppError } from '../../middleware/errorHandler';
import {
  createBooksClient,
  type BooksContactDiscoveryRecord,
  type BooksContactPersonPayload,
  type CreateBooksCustomerPayload,
} from '../books/booksClient';
import { createCrmClient, type CrmRecord } from '../crm/crmClient';

const DEFAULT_RECONCILIATION_MAX_ATTEMPTS = 3;
const DEFAULT_RECONCILIATION_DELAYS_MS = [500, 1500, 3000];
const DEFAULT_LEASE_DURATION_MS = 60_000;
const DEFAULT_LOCK_WAIT_MAX_ATTEMPTS = 40;
const DEFAULT_LOCK_WAIT_DELAY_MS = 150;
const DEFAULT_OUTBOX_MAX_ATTEMPTS = 10;

export type CustomerSyncOutcome =
  | 'EXISTING_MAPPING'
  | 'MATCHED_BY_TAX_ID'
  | 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
  | 'AMBIGUOUS_MANUAL_RESOLUTION'
  | 'CREATED'
  | 'RECONCILED_AFTER_TIMEOUT'
  | 'UNKNOWN_PENDING_RECONCILIATION'
  | 'DRY_RUN_CREATE_PLANNED'
  | 'SYNC_FAILED';

export type CustomerCreationState =
  | 'UNKNOWN'
  | 'CREATED'
  | 'RECONCILED'
  | 'FAILED'
  | 'NOT_ATTEMPTED';

export interface CustomerSyncInput {
  crmAccountId: string;
  crmContactId?: string | null;
  currency?: string;
  dryRun?: boolean;
  correlationId?: string;
}

export interface SanitizedCustomerPayloadPreview {
  contact_name: string;
  company_name?: string;
  contact_type: 'customer';
  currency_code: string;
  hasBillingAddress: boolean;
  billingCity: string | null;
  billingCountry: string | null;
  hasTaxId: boolean;
  hasPrimaryContactPerson: boolean;
  primaryContactName: string | null;
  primaryContactHasEmail: boolean;
  primaryContactHasPhone: boolean;
}

export interface CustomerSyncResult {
  outcome: CustomerSyncOutcome;
  creationOutcome?: CustomerCreationState;
  idempotencyKey?: string;
  reconciliationAttempts?: number;
  dryRun: boolean;
  correlationId: string;
  crmAccountId: string;
  crmContactId: string | null;
  customerId: string | null;
  zohoContactId: string | null;
  matchingStatus: CustomerMatchStatus;
  candidates: Array<{
    candidateZohoContactId: string;
    candidateName: string;
    matchScore: string;
    matchReason: string;
  }>;
  plannedCreatePreview?: SanitizedCustomerPayloadPreview;
  failureReason?: string;
}

export interface CustomerOutboxPayload extends Record<string, unknown> {
  outcome: 'IN_PROGRESS' | 'UNKNOWN' | 'COMPLETED' | 'AMBIGUOUS' | 'FAILED';
  crmAccountId: string;
  crmContactId: string | null;
  organizationId: string;
  idempotencyKey: string;
  initialCorrelationId: string;
  lastCorrelationId: string;
  accountName?: string | null;
  companyName?: string | null;
  taxId?: string | null;
  hasEmail?: boolean;
  zohoContactId?: string | null;
  postAttemptStartedAt?: string | null;
  reconciliationAttempts?: number;
  lastCheckedAt?: string | null;
}

export interface AcquireCustomerSyncLeaseInput {
  idempotencyKey: string;
  crmAccountId: string;
  crmContactId: string | null;
  organizationId: string;
  correlationId: string;
  workerId: string;
  leaseDurationMs: number;
  maxAttempts: number;
  now: Date;
}

export interface AcquireCustomerSyncLeaseResult {
  acquired: boolean;
  holderWorkerId: string | null;
  lockExpiresAt: Date | null;
  outbox: OutboxEvent;
  previousOutbox: OutboxEvent | null;
  customer: Customer | null;
}

export interface UpdateCustomerOutboxStateInput {
  idempotencyKey: string;
  workerId: string;
  status: OutboxEventStatus;
  payload: CustomerOutboxPayload;
  attempts?: number;
  nextRetryAt?: Date | null;
  processedAt?: Date | null;
  lastError?: string | null;
  releaseLock?: boolean;
}

export interface CustomerRepository {
  findByCrmCustomerId(crmCustomerId: string): Promise<Customer | null>;
  findCandidatesByCustomerId(customerId: string): Promise<CustomerMatchCandidate[]>;
  findOutboxByIdempotencyKey(idempotencyKey: string): Promise<OutboxEvent | null>;
  acquireSyncLease(input: AcquireCustomerSyncLeaseInput): Promise<AcquireCustomerSyncLeaseResult>;
  updateOutboxState(input: UpdateCustomerOutboxStateInput): Promise<OutboxEvent>;
  upsertCustomer(data: {
    crmCustomerId: string;
    name: string;
    companyName: string | null;
    email: string | null;
    phone: string | null;
    taxId: string | null;
    currency: string;
    zohoContactId?: string | null;
    matchingStatus: CustomerMatchStatus;
    matchedAt?: Date | null;
    matchFailureReason?: string | null;
  }): Promise<Customer>;
  replacePendingCandidates(
    customerId: string,
    candidates: Array<{
      candidateZohoContactId: string;
      candidateName: string;
      candidateEmail?: string | null;
      candidateTaxId?: string | null;
      matchScore: string;
      matchReason: string;
    }>
  ): Promise<CustomerMatchCandidate[]>;
  listAmbiguousCustomers?: () => Promise<
    Array<Customer & { matchCandidates: CustomerMatchCandidate[] }>
  >;
  resolveMatchCandidate?: (params: {
    customerId: string;
    crmAccountId: string;
    candidateZohoContactId: string;
    organizationId: string;
    resolvedBy: string | null;
    notes: string | null;
    now: Date;
  }) => Promise<Customer>;
}

export function buildCustomerIdempotencyKey(
  organizationId: string,
  crmAccountId: string
): string {
  return `books-customer:${organizationId}:${crmAccountId}`;
}

export function parseCustomerOutboxPayload(
  raw: Prisma.JsonValue | null | undefined
): CustomerOutboxPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.idempotencyKey !== 'string' || typeof obj.crmAccountId !== 'string') {
    return null;
  }
  return obj as CustomerOutboxPayload;
}

export const prismaCustomerRepository: CustomerRepository = {
  findByCrmCustomerId(crmCustomerId) {
    return prisma.customer.findUnique({ where: { crmCustomerId } });
  },

  findCandidatesByCustomerId(customerId) {
    return prisma.customerMatchCandidate.findMany({
      where: { customerId, status: MatchCandidateStatus.PENDING },
      orderBy: [{ matchScore: 'desc' }, { createdAt: 'asc' }],
    });
  },

  findOutboxByIdempotencyKey(idempotencyKey) {
    return prisma.outboxEvent.findUnique({ where: { idempotencyKey } });
  },

  acquireSyncLease(input) {
    return prisma.$transaction(async (tx) => {
      // Cross-process PostgreSQL transaction-scoped advisory lock serialized per CRM Account + Org
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_customer_sync'::text), hashtext(${input.idempotencyKey}::text))`;

      const existingOutbox = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      const existingCustomer = await tx.customer.findUnique({
        where: { crmCustomerId: input.crmAccountId },
      });

      const lockActive =
        existingOutbox?.status === OutboxEventStatus.PROCESSING &&
        existingOutbox.lockedBy !== null &&
        existingOutbox.lockedBy !== input.workerId &&
        existingOutbox.lockExpiresAt !== null &&
        existingOutbox.lockExpiresAt.getTime() > input.now.getTime();

      if (lockActive && existingOutbox) {
        return {
          acquired: false,
          holderWorkerId: existingOutbox.lockedBy,
          lockExpiresAt: existingOutbox.lockExpiresAt,
          outbox: existingOutbox,
          previousOutbox: existingOutbox,
          customer: existingCustomer,
        };
      }

      const previousPayload = parseCustomerOutboxPayload(existingOutbox?.payload);
      const initialCorrelationId =
        previousPayload?.initialCorrelationId ??
        existingOutbox?.correlationId ??
        input.correlationId;

      const preservedOutcome =
        previousPayload?.outcome === 'UNKNOWN'
          ? 'UNKNOWN'
          : previousPayload?.outcome === 'COMPLETED'
            ? 'COMPLETED'
            : previousPayload?.outcome === 'AMBIGUOUS'
              ? 'AMBIGUOUS'
              : 'IN_PROGRESS';

      const nextPayload: CustomerOutboxPayload = {
        ...(previousPayload ?? {}),
        outcome: preservedOutcome,
        crmAccountId: input.crmAccountId,
        crmContactId: input.crmContactId ?? previousPayload?.crmContactId ?? null,
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
        initialCorrelationId,
        lastCorrelationId: input.correlationId,
      };

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);

      const outbox = await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.idempotencyKey },
        create: {
          aggregateType: 'Customer',
          aggregateId: input.crmAccountId,
          eventType: 'ZOHO_BOOKS_CUSTOMER_CREATE',
          idempotencyKey: input.idempotencyKey,
          correlationId: initialCorrelationId,
          payload: nextPayload as unknown as Prisma.InputJsonValue,
          status: OutboxEventStatus.PROCESSING,
          attempts: 0,
          maxAttempts: input.maxAttempts,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
        },
        update: {
          status: OutboxEventStatus.PROCESSING,
          payload: nextPayload as unknown as Prisma.InputJsonValue,
          lockedAt: input.now,
          lockedBy: input.workerId,
          lockExpiresAt,
          ...(existingOutbox?.correlationId ? {} : { correlationId: initialCorrelationId }),
        },
      });

      return {
        acquired: true,
        holderWorkerId: input.workerId,
        lockExpiresAt,
        outbox,
        previousOutbox: existingOutbox,
        customer: existingCustomer,
      };
    });
  },

  updateOutboxState(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_customer_sync'::text), hashtext(${input.idempotencyKey}::text))`;

      const current = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      if (!current) {
        throw new AppError(
          `OutboxEvent ${input.idempotencyKey} was not found during state update`,
          500,
          'OUTBOX_STATE_MISSING'
        );
      }

      if (current.lockedBy !== null && current.lockedBy !== input.workerId) {
        return current;
      }

      const releaseLock = input.releaseLock ?? input.status !== OutboxEventStatus.PROCESSING;

      return tx.outboxEvent.update({
        where: { idempotencyKey: input.idempotencyKey },
        data: {
          status: input.status,
          payload: input.payload as unknown as Prisma.InputJsonValue,
          ...(input.attempts !== undefined ? { attempts: input.attempts } : {}),
          ...(input.nextRetryAt !== undefined ? { nextRetryAt: input.nextRetryAt } : {}),
          ...(input.processedAt !== undefined ? { processedAt: input.processedAt } : {}),
          ...(input.lastError !== undefined ? { lastError: input.lastError } : {}),
          ...(releaseLock ? { lockedBy: null, lockedAt: null, lockExpiresAt: null } : {}),
        },
      });
    });
  },

  upsertCustomer(data) {
    return prisma.customer.upsert({
      where: { crmCustomerId: data.crmCustomerId },
      create: {
        crmCustomerId: data.crmCustomerId,
        name: data.name,
        companyName: data.companyName,
        email: data.email,
        phone: data.phone,
        taxId: data.taxId,
        currency: data.currency,
        zohoContactId: data.zohoContactId ?? null,
        matchingStatus: data.matchingStatus,
        matchedAt: data.matchedAt ?? null,
        matchFailureReason: data.matchFailureReason ?? null,
      },
      update: {
        name: data.name,
        companyName: data.companyName,
        email: data.email,
        phone: data.phone,
        taxId: data.taxId,
        currency: data.currency,
        ...(data.zohoContactId !== undefined ? { zohoContactId: data.zohoContactId } : {}),
        matchingStatus: data.matchingStatus,
        ...(data.matchedAt !== undefined ? { matchedAt: data.matchedAt } : {}),
        matchFailureReason: data.matchFailureReason ?? null,
      },
    });
  },

  async replacePendingCandidates(customerId, candidates) {
    return prisma.$transaction(async (tx) => {
      await tx.customerMatchCandidate.updateMany({
        where: { customerId, status: MatchCandidateStatus.PENDING },
        data: { status: MatchCandidateStatus.SUPERSEDED },
      });

      const saved: CustomerMatchCandidate[] = [];
      for (const candidate of candidates) {
        const row = await tx.customerMatchCandidate.upsert({
          where: {
            customerId_candidateZohoContactId: {
              customerId,
              candidateZohoContactId: candidate.candidateZohoContactId,
            },
          },
          create: {
            customerId,
            candidateZohoContactId: candidate.candidateZohoContactId,
            candidateName: candidate.candidateName,
            candidateEmail: candidate.candidateEmail ?? null,
            candidateTaxId: candidate.candidateTaxId ?? null,
            matchScore: new Prisma.Decimal(candidate.matchScore),
            matchReason: candidate.matchReason,
            status: MatchCandidateStatus.PENDING,
          },
          update: {
            candidateName: candidate.candidateName,
            candidateEmail: candidate.candidateEmail ?? null,
            candidateTaxId: candidate.candidateTaxId ?? null,
            matchScore: new Prisma.Decimal(candidate.matchScore),
            matchReason: candidate.matchReason,
            status: MatchCandidateStatus.PENDING,
          },
        });
        saved.push(row);
      }
      return saved;
    });
  },

  listAmbiguousCustomers() {
    return prisma.customer.findMany({
      where: { matchingStatus: CustomerMatchStatus.AMBIGUOUS },
      include: {
        matchCandidates: {
          where: { status: MatchCandidateStatus.PENDING },
          orderBy: [{ matchScore: 'desc' }, { createdAt: 'asc' }],
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
  },

  async resolveMatchCandidate(params) {
    return prisma.$transaction(async (tx) => {
      const idempotencyKey = buildCustomerIdempotencyKey(
        params.organizationId,
        params.crmAccountId
      );
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_customer_sync'::text), hashtext(${idempotencyKey}::text))`;

      await tx.customerMatchCandidate.updateMany({
        where: {
          customerId: params.customerId,
          candidateZohoContactId: params.candidateZohoContactId,
          status: MatchCandidateStatus.PENDING,
        },
        data: {
          status: MatchCandidateStatus.APPROVED,
          resolvedBy: params.resolvedBy,
          resolvedAt: params.now,
          resolutionNotes: params.notes,
        },
      });

      await tx.customerMatchCandidate.updateMany({
        where: {
          customerId: params.customerId,
          candidateZohoContactId: { not: params.candidateZohoContactId },
          status: MatchCandidateStatus.PENDING,
        },
        data: {
          status: MatchCandidateStatus.REJECTED,
          resolvedBy: params.resolvedBy,
          resolvedAt: params.now,
          resolutionNotes: params.notes ?? 'Superseded by manual candidate selection',
        },
      });

      const updated = await tx.customer.update({
        where: { id: params.customerId },
        data: {
          zohoContactId: params.candidateZohoContactId,
          matchingStatus: CustomerMatchStatus.MANUALLY_RESOLVED,
          matchedAt: params.now,
          matchFailureReason: null,
        },
      });

      await tx.outboxEvent.updateMany({
        where: { idempotencyKey },
        data: {
          status: OutboxEventStatus.COMPLETED,
          processedAt: params.now,
          lastError: null,
          lockedBy: null,
          lockedAt: null,
          lockExpiresAt: null,
        },
      });

      return updated;
    });
  },
};

export interface CustomerSyncClients {
  crm: Pick<ReturnType<typeof createCrmClient>, 'getRecordById'>;
  books: Pick<
    ReturnType<typeof createBooksClient>,
    'getOrganizationId' | 'getContactById' | 'searchContacts' | 'createCustomerContact'
  >;
  repository: CustomerRepository;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  workerId?: string;
  leaseDurationMs?: number;
  lockWaitMaxAttempts?: number;
  lockWaitDelayMs?: number;
  reconciliationMaxAttempts?: number;
  reconciliationDelaysMs?: number[];
}

export function normalizeCompanyName(input: string | null | undefined): string {
  return (input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function normalizeTaxId(input: string | null | undefined): string {
  return (input ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .trim();
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : null;
}

function extractRealTaxId(account: CrmRecord): string | null {
  const candidates = [
    account.TRN,
    account.TRN_Number,
    account.Tax_ID,
    account.Tax_Registration_Number,
    account.VAT_Number,
    account.GST_No,
  ];
  for (const val of candidates) {
    const str = asNonEmptyString(val);
    if (str) return str;
  }
  return null;
}

function buildBooksCustomerPayload(
  crmAccount: CrmRecord,
  crmContact: CrmRecord | null,
  currency: string
): CreateBooksCustomerPayload {
  const accountName = asNonEmptyString(crmAccount.Account_Name);
  if (!accountName) {
    throw new AppError(
      `CRM Account ${crmAccount.id} is missing Account_Name`,
      422,
      'CRM_ACCOUNT_NAME_MISSING'
    );
  }

  const taxId = extractRealTaxId(crmAccount);
  const website = asNonEmptyString(crmAccount.Website);

  const address = asNonEmptyString(crmAccount.Billing_Street);
  const city = asNonEmptyString(crmAccount.Billing_City);
  const state = asNonEmptyString(crmAccount.Billing_State);
  const zip = asNonEmptyString(crmAccount.Billing_Code);
  const country = asNonEmptyString(crmAccount.Billing_Country);

  const hasAddress = Boolean(address || city || state || zip || country);

  const contactPersons: BooksContactPersonPayload[] = [];
  if (crmContact) {
    const firstName = asNonEmptyString(crmContact.First_Name) ?? undefined;
    const lastName =
      asNonEmptyString(crmContact.Last_Name) ??
      asNonEmptyString(crmContact.Full_Name) ??
      accountName;
    const email = asNonEmptyString(crmContact.Email) ?? undefined;
    const phone =
      asNonEmptyString(crmContact.Phone) ?? asNonEmptyString(crmContact.Mobile) ?? undefined;

    contactPersons.push({
      ...(firstName ? { first_name: firstName } : {}),
      last_name: lastName,
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
      is_primary_contact: true,
    });
  }

  return {
    contact_name: accountName,
    company_name: accountName,
    contact_type: 'customer',
    currency_code: currency,
    ...(website ? { website } : {}),
    ...(hasAddress
      ? {
          billing_address: {
            ...(address ? { address } : {}),
            ...(city ? { city } : {}),
            ...(state ? { state } : {}),
            ...(zip ? { zip } : {}),
            ...(country ? { country } : {}),
          },
        }
      : {}),
    ...(taxId ? { tax_reg_no: taxId } : {}),
    notes: `Synced from Zoho CRM Account ${crmAccount.id}`,
    ...(contactPersons.length > 0 ? { contact_persons: contactPersons } : {}),
  };
}

function buildSanitizedPreview(payload: CreateBooksCustomerPayload): SanitizedCustomerPayloadPreview {
  const primary = payload.contact_persons?.[0];
  const primaryName = primary
    ? [primary.first_name, primary.last_name].filter(Boolean).join(' ')
    : null;

  return {
    contact_name: payload.contact_name,
    company_name: payload.company_name,
    contact_type: payload.contact_type,
    currency_code: payload.currency_code,
    hasBillingAddress: Boolean(payload.billing_address),
    billingCity: payload.billing_address?.city ?? null,
    billingCountry: payload.billing_address?.country ?? null,
    hasTaxId: Boolean(payload.tax_reg_no),
    hasPrimaryContactPerson: Boolean(primary),
    primaryContactName: primaryName,
    primaryContactHasEmail: Boolean(primary?.email),
    primaryContactHasPhone: Boolean(primary?.phone),
  };
}

function dedupeBooksContacts(contacts: BooksContactDiscoveryRecord[]): BooksContactDiscoveryRecord[] {
  const byId = new Map<string, BooksContactDiscoveryRecord>();
  for (const c of contacts) {
    if (c.contactId && !byId.has(c.contactId)) {
      byId.set(c.contactId, c);
    }
  }
  return Array.from(byId.values());
}

/**
 * A creation error is ONLY considered definitively non-created when Zoho Books returned
 * an explicit HTTP 4xx rejection other than timeout (408) or rate-limiting (429).
 * Timeouts, dropped connections (httpStatus === null), and 5xx/gateway failures keep outcome UNKNOWN.
 */
function isDefinitiveClientRejection(error: unknown): boolean {
  if (!(error instanceof ZohoApiRequestError)) {
    return false;
  }
  if (error.isTimeout || error.isUncertainOutcome || error.httpStatus === null) {
    return false;
  }
  return (
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 408 &&
    error.httpStatus !== 429
  );
}

export function createCustomerSyncService(
  deps: Partial<CustomerSyncClients> = {}
) {
  const crm = deps.crm ?? createCrmClient();
  const books = deps.books ?? createBooksClient();
  const repository = deps.repository ?? prismaCustomerRepository;
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const workerId = deps.workerId ?? `worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const lockWaitMaxAttempts = Math.max(1, deps.lockWaitMaxAttempts ?? DEFAULT_LOCK_WAIT_MAX_ATTEMPTS);
  const lockWaitDelayMs = Math.max(0, deps.lockWaitDelayMs ?? DEFAULT_LOCK_WAIT_DELAY_MS);
  const reconciliationMaxAttempts = Math.max(
    1,
    deps.reconciliationMaxAttempts ?? DEFAULT_RECONCILIATION_MAX_ATTEMPTS
  );
  const reconciliationDelaysMs =
    deps.reconciliationDelaysMs ?? DEFAULT_RECONCILIATION_DELAYS_MS;

  async function persistAmbiguousCandidates(input: {
    crmAccountId: string;
    accountName: string;
    email: string | null;
    phone: string | null;
    taxId: string | null;
    currency: string;
    candidates: Array<{
      candidateZohoContactId: string;
      candidateName: string;
      candidateTaxId?: string | null;
      matchScore: string;
      matchReason: string;
    }>;
  }): Promise<Customer> {
    const customer = await repository.upsertCustomer({
      crmCustomerId: input.crmAccountId,
      name: input.accountName,
      companyName: input.accountName,
      email: input.email,
      phone: input.phone,
      taxId: input.taxId,
      currency: input.currency,
      matchingStatus: CustomerMatchStatus.AMBIGUOUS,
      matchFailureReason: 'Manual resolution required for Zoho Books customer match',
    });

    await repository.replacePendingCandidates(customer.id, input.candidates);
    return customer;
  }

  async function searchAllIdentifyingFieldsOnce(params: {
    contactName: string | null;
    companyName: string | null;
    email: string | null;
    taxId: string | null;
    correlationId: string;
  }): Promise<BooksContactDiscoveryRecord[]> {
    const found: BooksContactDiscoveryRecord[] = [];
    const emailMatchedIds = new Set<string>();

    if (params.contactName) {
      const byName = await books.searchContacts(
        { searchText: params.contactName, contactType: 'customer' },
        { correlationId: params.correlationId }
      );
      found.push(...byName.data);
    }

    if (params.companyName) {
      const byCompany = await books.searchContacts(
        { companyName: params.companyName, contactType: 'customer' },
        { correlationId: params.correlationId }
      );
      found.push(...byCompany.data);
    }

    if (params.email) {
      const byEmail = await books.searchContacts(
        { email: params.email, contactType: 'customer' },
        { correlationId: params.correlationId }
      );
      for (const c of byEmail.data) {
        if (c.contactId) emailMatchedIds.add(c.contactId);
      }
      found.push(...byEmail.data);
    }

    if (params.taxId) {
      const byTax = await books.searchContacts(
        { searchText: params.taxId, contactType: 'customer' },
        { correlationId: params.correlationId }
      );
      found.push(...byTax.data);
    }

    const deduped = dedupeBooksContacts(found);
    const normTargetContact = normalizeCompanyName(params.contactName);
    const normTargetCompany = normalizeCompanyName(params.companyName);
    const normTargetTax = normalizeTaxId(params.taxId);

    return deduped.filter((candidate) => {
      if (normTargetTax && normalizeTaxId(candidate.taxId) === normTargetTax) {
        return true;
      }
      if (emailMatchedIds.has(candidate.contactId)) {
        return true;
      }
      const candContact = normalizeCompanyName(candidate.contactName);
      const candCompany = normalizeCompanyName(candidate.companyName);
      return Boolean(
        (normTargetContact && (candContact === normTargetContact || candCompany === normTargetContact)) ||
          (normTargetCompany && (candCompany === normTargetCompany || candContact === normTargetCompany))
      );
    });
  }

  async function reconcileCreateAfterUncertainty(params: {
    contactName: string | null;
    companyName: string | null;
    email: string | null;
    taxId: string | null;
    correlationId: string;
    maxAttempts?: number;
  }): Promise<{
    matches: BooksContactDiscoveryRecord[];
    attemptsUsed: number;
    lastSearchError: string | null;
  }> {
    const maxAttempts = Math.max(1, params.maxAttempts ?? reconciliationMaxAttempts);
    let lastSearchError: string | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (attempt > 0) {
        const delayMs =
          reconciliationDelaysMs[
            Math.min(attempt - 1, Math.max(0, reconciliationDelaysMs.length - 1))
          ] ?? 500;
        if (delayMs > 0) {
          await sleep(delayMs);
        }
      }

      try {
        const matches = await searchAllIdentifyingFieldsOnce({
          contactName: params.contactName,
          companyName: params.companyName,
          email: params.email,
          taxId: params.taxId,
          correlationId: params.correlationId,
        });

        if (matches.length > 0) {
          return {
            matches,
            attemptsUsed: attempt + 1,
            lastSearchError: null,
          };
        }
        lastSearchError = null;
      } catch (err) {
        lastSearchError =
          redactErrorMessage(err instanceof Error ? err : 'Books reconciliation search failed') ??
          'Books reconciliation search failed';
      }
    }

    return {
      matches: [],
      attemptsUsed: maxAttempts,
      lastSearchError,
    };
  }

  async function resolveCrmCustomerDetails(
    input: CustomerSyncInput,
    correlationId: string,
    fallback?: { accountName?: string | null; companyName?: string | null; taxId?: string | null }
  ): Promise<{
    crmAccount: CrmRecord | null;
    crmContact: CrmRecord | null;
    accountName: string;
    companyName: string;
    taxId: string | null;
    currency: string;
    contactEmail: string | null;
    contactPhone: string | null;
  }> {
    const [accountRes, contactRes] = await Promise.all([
      crm.getRecordById('Accounts', input.crmAccountId, { correlationId }),
      input.crmContactId
        ? crm.getRecordById('Contacts', input.crmContactId, { correlationId })
        : Promise.resolve(null),
    ]);

    const crmAccount = accountRes.data;
    if (!crmAccount && !fallback?.accountName) {
      throw new AppError(
        `CRM Account ${input.crmAccountId} was not found`,
        404,
        'CRM_ACCOUNT_NOT_FOUND'
      );
    }

    const crmContact = contactRes?.data ?? null;
    const accountName =
      asNonEmptyString(crmAccount?.Account_Name) ?? asNonEmptyString(fallback?.accountName);
    if (!accountName) {
      throw new AppError(
        `CRM Account ${input.crmAccountId} is missing Account_Name`,
        422,
        'CRM_ACCOUNT_NAME_MISSING'
      );
    }

    const taxId = (crmAccount ? extractRealTaxId(crmAccount) : null) ?? fallback?.taxId ?? null;
    const currency =
      asNonEmptyString(crmAccount?.Currency) ?? input.currency ?? 'AED';
    const contactEmail = asNonEmptyString(crmContact?.Email);
    const contactPhone =
      asNonEmptyString(crmContact?.Phone) ?? asNonEmptyString(crmContact?.Mobile);

    return {
      crmAccount,
      crmContact,
      accountName,
      companyName: fallback?.companyName ?? accountName,
      taxId,
      currency,
      contactEmail,
      contactPhone,
    };
  }

  async function finalizeReconciliationOutcome(params: {
    input: CustomerSyncInput;
    leaseOwnerId: string;
    correlationId: string;
    idempotencyKey: string;
    organizationId: string;
    dryRun: boolean;
    accountName: string;
    companyName: string;
    contactEmail: string | null;
    contactPhone: string | null;
    taxId: string | null;
    currency: string;
    existingCustomer: Customer | null;
    outbox: OutboxEvent | null;
    basePayload: CustomerOutboxPayload;
    reconciled: {
      matches: BooksContactDiscoveryRecord[];
      attemptsUsed: number;
      lastSearchError: string | null;
    };
    initialErrorReason: string | null;
  }): Promise<CustomerSyncResult> {
    const previousReconcileAttempts = params.basePayload.reconciliationAttempts ?? 0;
    const totalReconcileAttempts = previousReconcileAttempts + params.reconciled.attemptsUsed;

    if (params.reconciled.matches.length === 1) {
      const found = params.reconciled.matches[0];
      if (!params.dryRun) {
        const saved = await repository.upsertCustomer({
          crmCustomerId: params.input.crmAccountId,
          name: params.accountName,
          companyName: params.companyName,
          email: params.contactEmail,
          phone: params.contactPhone,
          taxId: params.taxId,
          currency: params.currency,
          zohoContactId: found.contactId,
          matchingStatus: CustomerMatchStatus.MATCHED,
          matchedAt: now(),
          matchFailureReason: null,
        });

        await repository.updateOutboxState({
          idempotencyKey: params.idempotencyKey,
          workerId: params.leaseOwnerId,
          status: OutboxEventStatus.COMPLETED,
          attempts: (params.outbox?.attempts ?? 0) + 1,
          processedAt: now(),
          lastError: null,
          releaseLock: true,
          payload: {
            ...params.basePayload,
            outcome: 'COMPLETED',
            zohoContactId: found.contactId,
            reconciliationAttempts: totalReconcileAttempts,
            lastCheckedAt: now().toISOString(),
          },
        });

        return {
          outcome: 'RECONCILED_AFTER_TIMEOUT',
          creationOutcome: 'RECONCILED',
          idempotencyKey: params.idempotencyKey,
          reconciliationAttempts: totalReconcileAttempts,
          dryRun: false,
          correlationId: params.correlationId,
          crmAccountId: params.input.crmAccountId,
          crmContactId: params.input.crmContactId ?? null,
          customerId: saved.id,
          zohoContactId: found.contactId,
          matchingStatus: CustomerMatchStatus.MATCHED,
          candidates: [],
        };
      }

      return {
        outcome: 'RECONCILED_AFTER_TIMEOUT',
        creationOutcome: 'RECONCILED',
        idempotencyKey: params.idempotencyKey,
        reconciliationAttempts: totalReconcileAttempts,
        dryRun: true,
        correlationId: params.correlationId,
        crmAccountId: params.input.crmAccountId,
        crmContactId: params.input.crmContactId ?? null,
        customerId: params.existingCustomer?.id ?? null,
        zohoContactId: found.contactId,
        matchingStatus: CustomerMatchStatus.MATCHED,
        candidates: [],
      };
    }

    if (params.reconciled.matches.length > 1) {
      const candidateList = params.reconciled.matches.map((m) => ({
        candidateZohoContactId: m.contactId,
        candidateName: m.contactName,
        candidateTaxId: m.taxId,
        matchScore: '90.00',
        matchReason: 'timeout_reconciliation_multiple_matches',
      }));

      let customerId = params.existingCustomer?.id ?? null;
      if (!params.dryRun) {
        const saved = await persistAmbiguousCandidates({
          crmAccountId: params.input.crmAccountId,
          accountName: params.accountName,
          email: params.contactEmail,
          phone: params.contactPhone,
          taxId: params.taxId,
          currency: params.currency,
          candidates: candidateList,
        });
        customerId = saved.id;

        await repository.updateOutboxState({
          idempotencyKey: params.idempotencyKey,
          workerId: params.leaseOwnerId,
          status: OutboxEventStatus.FAILED,
          attempts: (params.outbox?.attempts ?? 0) + 1,
          lastError: 'Ambiguous Books candidates found during timeout reconciliation',
          releaseLock: true,
          payload: {
            ...params.basePayload,
            outcome: 'AMBIGUOUS',
            reconciliationAttempts: totalReconcileAttempts,
            lastCheckedAt: now().toISOString(),
          },
        });
      }

      return {
        outcome: 'AMBIGUOUS_MANUAL_RESOLUTION',
        creationOutcome: 'RECONCILED',
        idempotencyKey: params.idempotencyKey,
        reconciliationAttempts: totalReconcileAttempts,
        dryRun: params.dryRun,
        correlationId: params.correlationId,
        crmAccountId: params.input.crmAccountId,
        crmContactId: params.input.crmContactId ?? null,
        customerId,
        zohoContactId: null,
        matchingStatus: CustomerMatchStatus.AMBIGUOUS,
        candidates: candidateList.map((c) => ({
          candidateZohoContactId: c.candidateZohoContactId,
          candidateName: c.candidateName,
          matchScore: c.matchScore,
          matchReason: c.matchReason,
        })),
      };
    }

    // 0 matches found across bounded reconciliation -> remain UNKNOWN / PENDING
    const reasonParts = [
      'Customer creation outcome in Zoho Books is UNKNOWN and requires manual or scheduled reconciliation before any retry',
      params.initialErrorReason ? `createError=${params.initialErrorReason}` : null,
      params.reconciled.lastSearchError
        ? `reconcileError=${params.reconciled.lastSearchError}`
        : null,
    ].filter(Boolean);
    const uncertainReason = reasonParts.join('; ');

    let customerId = params.existingCustomer?.id ?? null;
    if (!params.dryRun) {
      const uncertainCustomer = await repository.upsertCustomer({
        crmCustomerId: params.input.crmAccountId,
        name: params.accountName,
        companyName: params.companyName,
        email: params.contactEmail,
        phone: params.contactPhone,
        taxId: params.taxId,
        currency: params.currency,
        matchingStatus: CustomerMatchStatus.SYNC_FAILED,
        matchFailureReason: uncertainReason,
      });
      customerId = uncertainCustomer.id;

      const nextRetryDelayMs =
        reconciliationDelaysMs[reconciliationDelaysMs.length - 1] ?? 3000;

      await repository.updateOutboxState({
        idempotencyKey: params.idempotencyKey,
        workerId: params.leaseOwnerId,
        status: OutboxEventStatus.PENDING,
        attempts: (params.outbox?.attempts ?? 0) + 1,
        nextRetryAt: new Date(now().getTime() + nextRetryDelayMs),
        lastError: uncertainReason,
        releaseLock: true,
        payload: {
          ...params.basePayload,
          outcome: 'UNKNOWN',
          accountName: params.accountName,
          companyName: params.companyName,
          taxId: params.taxId,
          hasEmail: Boolean(params.contactEmail),
          reconciliationAttempts: totalReconcileAttempts,
          lastCheckedAt: now().toISOString(),
        },
      });
    }

    return {
      outcome: 'UNKNOWN_PENDING_RECONCILIATION',
      creationOutcome: 'UNKNOWN',
      idempotencyKey: params.idempotencyKey,
      reconciliationAttempts: totalReconcileAttempts,
      dryRun: params.dryRun,
      correlationId: params.correlationId,
      crmAccountId: params.input.crmAccountId,
      crmContactId: params.input.crmContactId ?? null,
      customerId,
      zohoContactId: null,
      matchingStatus: params.dryRun
        ? (params.existingCustomer?.matchingStatus ?? CustomerMatchStatus.UNMATCHED)
        : CustomerMatchStatus.SYNC_FAILED,
      candidates: [],
      failureReason: uncertainReason,
    };
  }

  async function executeDryRun(
    input: CustomerSyncInput,
    correlationId: string,
    organizationId: string,
    idempotencyKey: string
  ): Promise<CustomerSyncResult> {
    const existingCustomer = await repository.findByCrmCustomerId(input.crmAccountId);
    const existingOutbox = await repository.findOutboxByIdempotencyKey(idempotencyKey);
    const existingOutboxPayload = parseCustomerOutboxPayload(existingOutbox?.payload);

    if (
      existingCustomer?.zohoContactId &&
      (existingCustomer.matchingStatus === CustomerMatchStatus.MATCHED ||
        existingCustomer.matchingStatus === CustomerMatchStatus.MANUALLY_RESOLVED)
    ) {
      const remoteCheck = await books
        .getContactById(existingCustomer.zohoContactId, { correlationId })
        .catch(() => null);

      if (remoteCheck?.data) {
        return {
          outcome: 'EXISTING_MAPPING',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmAccountId: input.crmAccountId,
          crmContactId: input.crmContactId ?? null,
          customerId: existingCustomer.id,
          zohoContactId: existingCustomer.zohoContactId,
          matchingStatus: existingCustomer.matchingStatus,
          candidates: [],
        };
      }
    }

    if (existingOutboxPayload?.outcome === 'UNKNOWN') {
      const resolved = await resolveCrmCustomerDetails(
        { ...input, crmContactId: input.crmContactId ?? existingOutboxPayload.crmContactId ?? null },
        correlationId,
        {
          accountName: existingOutboxPayload.accountName ?? existingCustomer?.name ?? null,
          companyName: existingOutboxPayload.companyName ?? existingCustomer?.companyName ?? null,
          taxId: existingOutboxPayload.taxId ?? existingCustomer?.taxId ?? null,
        }
      );

      const reconciled = await reconcileCreateAfterUncertainty({
        contactName: resolved.accountName,
        companyName: resolved.companyName,
        email: resolved.contactEmail,
        taxId: resolved.taxId,
        correlationId,
        maxAttempts: 1,
      });

      return finalizeReconciliationOutcome({
        input,
        leaseOwnerId: workerId,
        correlationId,
        idempotencyKey,
        organizationId,
        dryRun: true,
        accountName: resolved.accountName,
        companyName: resolved.companyName,
        contactEmail: resolved.contactEmail,
        contactPhone: resolved.contactPhone,
        taxId: resolved.taxId,
        currency: resolved.currency,
        existingCustomer,
        outbox: existingOutbox,
        basePayload: existingOutboxPayload,
        reconciled,
        initialErrorReason: existingOutbox?.lastError ?? null,
      });
    }

    if (existingCustomer?.matchingStatus === CustomerMatchStatus.AMBIGUOUS) {
      const pending = await repository.findCandidatesByCustomerId(existingCustomer.id);
      if (pending.length > 0) {
        return {
          outcome:
            pending.length === 1
              ? 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
              : 'AMBIGUOUS_MANUAL_RESOLUTION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmAccountId: input.crmAccountId,
          crmContactId: input.crmContactId ?? null,
          customerId: existingCustomer.id,
          zohoContactId: null,
          matchingStatus: CustomerMatchStatus.AMBIGUOUS,
          candidates: pending.map((p) => ({
            candidateZohoContactId: p.candidateZohoContactId,
            candidateName: p.candidateName,
            matchScore: p.matchScore.toString(),
            matchReason: p.matchReason,
          })),
        };
      }
    }

    const resolved = await resolveCrmCustomerDetails(input, correlationId);
    if (!resolved.crmAccount) {
      throw new AppError(
        `CRM Account ${input.crmAccountId} was not found`,
        404,
        'CRM_ACCOUNT_NOT_FOUND'
      );
    }

    // 2. Exact tax ID match
    if (resolved.taxId) {
      const normTax = normalizeTaxId(resolved.taxId);
      const taxSearchRes = await books.searchContacts(
        { searchText: resolved.taxId, contactType: 'customer' },
        { correlationId }
      );
      const exactTaxMatches = dedupeBooksContacts(taxSearchRes.data).filter(
        (c) => normalizeTaxId(c.taxId) === normTax
      );

      if (exactTaxMatches.length === 1) {
        return {
          outcome: 'MATCHED_BY_TAX_ID',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmAccountId: input.crmAccountId,
          crmContactId: input.crmContactId ?? null,
          customerId: existingCustomer?.id ?? null,
          zohoContactId: exactTaxMatches[0].contactId,
          matchingStatus: CustomerMatchStatus.MATCHED,
          candidates: [],
        };
      }

      if (exactTaxMatches.length > 1) {
        return {
          outcome: 'AMBIGUOUS_MANUAL_RESOLUTION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmAccountId: input.crmAccountId,
          crmContactId: input.crmContactId ?? null,
          customerId: existingCustomer?.id ?? null,
          zohoContactId: null,
          matchingStatus: CustomerMatchStatus.AMBIGUOUS,
          candidates: exactTaxMatches.map((m) => ({
            candidateZohoContactId: m.contactId,
            candidateName: m.contactName,
            matchScore: '100.00',
            matchReason: 'duplicate_exact_tax_id',
          })),
        };
      }
    }

    // 3. Normalized company name candidate match
    const normAccountName = normalizeCompanyName(resolved.accountName);
    const nameSearchRes = await books.searchContacts(
      { searchText: resolved.accountName, contactType: 'customer' },
      { correlationId }
    );
    const nameMatches = dedupeBooksContacts(nameSearchRes.data).filter(
      (c) =>
        normalizeCompanyName(c.companyName) === normAccountName ||
        normalizeCompanyName(c.contactName) === normAccountName
    );

    if (nameMatches.length > 0) {
      const matchReason =
        nameMatches.length === 1
          ? 'single_normalized_company_name_candidate'
          : 'multiple_normalized_company_name_candidates';
      return {
        outcome:
          nameMatches.length === 1
            ? 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
            : 'AMBIGUOUS_MANUAL_RESOLUTION',
        creationOutcome: 'NOT_ATTEMPTED',
        idempotencyKey,
        dryRun: true,
        correlationId,
        crmAccountId: input.crmAccountId,
        crmContactId: input.crmContactId ?? null,
        customerId: existingCustomer?.id ?? null,
        zohoContactId: null,
        matchingStatus: CustomerMatchStatus.AMBIGUOUS,
        candidates: nameMatches.map((m) => ({
          candidateZohoContactId: m.contactId,
          candidateName: m.contactName,
          matchScore: '85.00',
          matchReason,
        })),
      };
    }

    const createPayload = buildBooksCustomerPayload(
      resolved.crmAccount,
      resolved.crmContact,
      resolved.currency
    );

    return {
      outcome: 'DRY_RUN_CREATE_PLANNED',
      creationOutcome: 'NOT_ATTEMPTED',
      idempotencyKey,
      dryRun: true,
      correlationId,
      crmAccountId: input.crmAccountId,
      crmContactId: input.crmContactId ?? null,
      customerId: existingCustomer?.id ?? null,
      zohoContactId: null,
      matchingStatus: existingCustomer?.matchingStatus ?? CustomerMatchStatus.UNMATCHED,
      candidates: [],
      plannedCreatePreview: buildSanitizedPreview(createPayload),
    };
  }

  async function acquireLeaseWithBoundedWait(params: {
    input: CustomerSyncInput;
    leaseOwnerId: string;
    correlationId: string;
    organizationId: string;
    idempotencyKey: string;
  }): Promise<AcquireCustomerSyncLeaseResult> {
    let lastAttempt: AcquireCustomerSyncLeaseResult | null = null;

    for (let attempt = 0; attempt < lockWaitMaxAttempts; attempt += 1) {
      const result = await repository.acquireSyncLease({
        idempotencyKey: params.idempotencyKey,
        crmAccountId: params.input.crmAccountId,
        crmContactId: params.input.crmContactId ?? null,
        organizationId: params.organizationId,
        correlationId: params.correlationId,
        workerId: params.leaseOwnerId,
        leaseDurationMs,
        maxAttempts: DEFAULT_OUTBOX_MAX_ATTEMPTS,
        now: now(),
      });

      if (result.acquired) {
        return result;
      }

      lastAttempt = result;
      if (attempt + 1 < lockWaitMaxAttempts && lockWaitDelayMs > 0) {
        await sleep(lockWaitDelayMs);
      } else if (attempt + 1 < lockWaitMaxAttempts) {
        await sleep(0);
      }
    }

    throw new AppError(
      `Customer sync for CRM Account ${params.input.crmAccountId} is currently locked by worker ${lastAttempt?.holderWorkerId ?? 'unknown'}`,
      409,
      'CUSTOMER_SYNC_LOCKED'
    );
  }

  async function executeLiveWithLease(params: {
    input: CustomerSyncInput;
    leaseOwnerId: string;
    correlationId: string;
    organizationId: string;
    idempotencyKey: string;
    lease: AcquireCustomerSyncLeaseResult;
  }): Promise<CustomerSyncResult> {
    const existingCustomer = params.lease.customer;
    const previousPayload = parseCustomerOutboxPayload(params.lease.previousOutbox?.payload);
    const currentPayload =
      parseCustomerOutboxPayload(params.lease.outbox.payload) ?? {
        outcome: 'IN_PROGRESS',
        crmAccountId: params.input.crmAccountId,
        crmContactId: params.input.crmContactId ?? null,
        organizationId: params.organizationId,
        idempotencyKey: params.idempotencyKey,
        initialCorrelationId: params.correlationId,
        lastCorrelationId: params.correlationId,
      };

    let finalizedOutbox = false;

    const completeOutbox = async (
      status: OutboxEventStatus,
      payload: CustomerOutboxPayload,
      extra?: { lastError?: string | null; processedAt?: Date | null }
    ) => {
      await repository.updateOutboxState({
        idempotencyKey: params.idempotencyKey,
        workerId: params.leaseOwnerId,
        status,
        payload,
        releaseLock: true,
        ...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
        ...(extra?.processedAt !== undefined ? { processedAt: extra.processedAt } : {}),
      });
      finalizedOutbox = true;
    };

    try {
      // 1. Existing DB mapping first
      if (
        existingCustomer?.zohoContactId &&
        (existingCustomer.matchingStatus === CustomerMatchStatus.MATCHED ||
          existingCustomer.matchingStatus === CustomerMatchStatus.MANUALLY_RESOLVED)
      ) {
        const remoteCheck = await books
          .getContactById(existingCustomer.zohoContactId, {
            correlationId: params.correlationId,
          })
          .catch(() => null);

        if (remoteCheck?.data) {
          await completeOutbox(OutboxEventStatus.COMPLETED, {
            ...currentPayload,
            outcome: 'COMPLETED',
            zohoContactId: existingCustomer.zohoContactId,
          }, { processedAt: params.lease.outbox.processedAt ?? now(), lastError: null });

          return {
            outcome: 'EXISTING_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey: params.idempotencyKey,
            dryRun: false,
            correlationId: params.correlationId,
            crmAccountId: params.input.crmAccountId,
            crmContactId: params.input.crmContactId ?? null,
            customerId: existingCustomer.id,
            zohoContactId: existingCustomer.zohoContactId,
            matchingStatus: existingCustomer.matchingStatus,
            candidates: [],
          };
        }
      }

      // 1b. Prior creation outcome is UNKNOWN -> NEVER issue a second POST; reconcile ONLY
      if (previousPayload?.outcome === 'UNKNOWN') {
        const effectiveContactId =
          params.input.crmContactId ?? previousPayload.crmContactId ?? null;

        const resolved = await resolveCrmCustomerDetails(
          { ...params.input, crmContactId: effectiveContactId },
          params.correlationId,
          {
            accountName: previousPayload.accountName ?? existingCustomer?.name ?? null,
            companyName: previousPayload.companyName ?? existingCustomer?.companyName ?? null,
            taxId: previousPayload.taxId ?? existingCustomer?.taxId ?? null,
          }
        );

        const reconciled = await reconcileCreateAfterUncertainty({
          contactName: resolved.accountName,
          companyName: resolved.companyName,
          email: resolved.contactEmail,
          taxId: resolved.taxId,
          correlationId: params.correlationId,
        });

        finalizedOutbox = true;
        return finalizeReconciliationOutcome({
          input: { ...params.input, crmContactId: effectiveContactId },
          leaseOwnerId: params.leaseOwnerId,
          correlationId: params.correlationId,
          idempotencyKey: params.idempotencyKey,
          organizationId: params.organizationId,
          dryRun: false,
          accountName: resolved.accountName,
          companyName: resolved.companyName,
          contactEmail: resolved.contactEmail,
          contactPhone: resolved.contactPhone,
          taxId: resolved.taxId,
          currency: resolved.currency,
          existingCustomer,
          outbox: params.lease.outbox,
          basePayload: {
            ...currentPayload,
            ...previousPayload,
            lastCorrelationId: params.correlationId,
          },
          reconciled,
          initialErrorReason: params.lease.previousOutbox?.lastError ?? null,
        });
      }

      // 1c. Surface prior AMBIGUOUS match without creating duplicates
      if (existingCustomer?.matchingStatus === CustomerMatchStatus.AMBIGUOUS) {
        const pending = await repository.findCandidatesByCustomerId(existingCustomer.id);
        if (pending.length > 0) {
          await completeOutbox(OutboxEventStatus.FAILED, {
            ...currentPayload,
            outcome: 'AMBIGUOUS',
          });

          return {
            outcome:
              pending.length === 1
                ? 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
                : 'AMBIGUOUS_MANUAL_RESOLUTION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey: params.idempotencyKey,
            dryRun: false,
            correlationId: params.correlationId,
            crmAccountId: params.input.crmAccountId,
            crmContactId: params.input.crmContactId ?? null,
            customerId: existingCustomer.id,
            zohoContactId: null,
            matchingStatus: CustomerMatchStatus.AMBIGUOUS,
            candidates: pending.map((p) => ({
              candidateZohoContactId: p.candidateZohoContactId,
              candidateName: p.candidateName,
              matchScore: p.matchScore.toString(),
              matchReason: p.matchReason,
            })),
          };
        }
      }

      // Fetch live CRM Account & optional Primary Contact
      const resolved = await resolveCrmCustomerDetails(params.input, params.correlationId);
      if (!resolved.crmAccount) {
        throw new AppError(
          `CRM Account ${params.input.crmAccountId} was not found`,
          404,
          'CRM_ACCOUNT_NOT_FOUND'
        );
      }

      // 2. Exact tax registration number match (when available)
      if (resolved.taxId) {
        const normTax = normalizeTaxId(resolved.taxId);
        const taxSearchRes = await books.searchContacts(
          { searchText: resolved.taxId, contactType: 'customer' },
          { correlationId: params.correlationId }
        );
        const exactTaxMatches = dedupeBooksContacts(taxSearchRes.data).filter(
          (c) => normalizeTaxId(c.taxId) === normTax
        );

        if (exactTaxMatches.length === 1) {
          const matched = exactTaxMatches[0];
          const saved = await repository.upsertCustomer({
            crmCustomerId: params.input.crmAccountId,
            name: resolved.accountName,
            companyName: resolved.companyName,
            email: resolved.contactEmail,
            phone: resolved.contactPhone,
            taxId: resolved.taxId,
            currency: resolved.currency,
            zohoContactId: matched.contactId,
            matchingStatus: CustomerMatchStatus.MATCHED,
            matchedAt: now(),
            matchFailureReason: null,
          });

          await completeOutbox(OutboxEventStatus.COMPLETED, {
            ...currentPayload,
            outcome: 'COMPLETED',
            zohoContactId: matched.contactId,
          }, { processedAt: now(), lastError: null });

          return {
            outcome: 'MATCHED_BY_TAX_ID',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey: params.idempotencyKey,
            dryRun: false,
            correlationId: params.correlationId,
            crmAccountId: params.input.crmAccountId,
            crmContactId: params.input.crmContactId ?? null,
            customerId: saved.id,
            zohoContactId: matched.contactId,
            matchingStatus: CustomerMatchStatus.MATCHED,
            candidates: [],
          };
        }

        if (exactTaxMatches.length > 1) {
          const candidateList = exactTaxMatches.map((m) => ({
            candidateZohoContactId: m.contactId,
            candidateName: m.contactName,
            candidateTaxId: m.taxId,
            matchScore: '100.00',
            matchReason: 'duplicate_exact_tax_id',
          }));

          const savedCustomer = await persistAmbiguousCandidates({
            crmAccountId: params.input.crmAccountId,
            accountName: resolved.accountName,
            email: resolved.contactEmail,
            phone: resolved.contactPhone,
            taxId: resolved.taxId,
            currency: resolved.currency,
            candidates: candidateList,
          });

          await completeOutbox(OutboxEventStatus.FAILED, {
            ...currentPayload,
            outcome: 'AMBIGUOUS',
          }, { lastError: 'Duplicate exact TRN candidates in Zoho Books' });

          return {
            outcome: 'AMBIGUOUS_MANUAL_RESOLUTION',
            creationOutcome: 'NOT_ATTEMPTED',
            idempotencyKey: params.idempotencyKey,
            dryRun: false,
            correlationId: params.correlationId,
            crmAccountId: params.input.crmAccountId,
            crmContactId: params.input.crmContactId ?? null,
            customerId: savedCustomer.id,
            zohoContactId: null,
            matchingStatus: CustomerMatchStatus.AMBIGUOUS,
            candidates: candidateList.map((c) => ({
              candidateZohoContactId: c.candidateZohoContactId,
              candidateName: c.candidateName,
              matchScore: c.matchScore,
              matchReason: c.matchReason,
            })),
          };
        }
      }

      // 3. Normalized company name as a candidate match ONLY
      const normAccountName = normalizeCompanyName(resolved.accountName);
      const nameSearchRes = await books.searchContacts(
        { searchText: resolved.accountName, contactType: 'customer' },
        { correlationId: params.correlationId }
      );
      const nameMatches = dedupeBooksContacts(nameSearchRes.data).filter(
        (c) =>
          normalizeCompanyName(c.companyName) === normAccountName ||
          normalizeCompanyName(c.contactName) === normAccountName
      );

      if (nameMatches.length > 0) {
        const matchReason =
          nameMatches.length === 1
            ? 'single_normalized_company_name_candidate'
            : 'multiple_normalized_company_name_candidates';
        const candidateList = nameMatches.map((m) => ({
          candidateZohoContactId: m.contactId,
          candidateName: m.contactName,
          candidateTaxId: m.taxId,
          matchScore: '85.00',
          matchReason,
        }));

        const savedCustomer = await persistAmbiguousCandidates({
          crmAccountId: params.input.crmAccountId,
          accountName: resolved.accountName,
          email: resolved.contactEmail,
          phone: resolved.contactPhone,
          taxId: resolved.taxId,
          currency: resolved.currency,
          candidates: candidateList,
        });

        await completeOutbox(OutboxEventStatus.FAILED, {
          ...currentPayload,
          outcome: 'AMBIGUOUS',
        }, { lastError: 'Normalized company name candidate requires manual resolution' });

        return {
          outcome:
            nameMatches.length === 1
              ? 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
              : 'AMBIGUOUS_MANUAL_RESOLUTION',
          creationOutcome: 'NOT_ATTEMPTED',
          idempotencyKey: params.idempotencyKey,
          dryRun: false,
          correlationId: params.correlationId,
          crmAccountId: params.input.crmAccountId,
          crmContactId: params.input.crmContactId ?? null,
          customerId: savedCustomer.id,
          zohoContactId: null,
          matchingStatus: CustomerMatchStatus.AMBIGUOUS,
          candidates: candidateList.map((c) => ({
            candidateZohoContactId: c.candidateZohoContactId,
            candidateName: c.candidateName,
            matchScore: c.matchScore,
            matchReason: c.matchReason,
          })),
        };
      }

      // 4. Write-ahead intent persistence BEFORE POST /contacts so any crash or timeout preserves UNKNOWN state
      const createPayload = buildBooksCustomerPayload(
        resolved.crmAccount,
        resolved.crmContact,
        resolved.currency
      );

      const writeAheadPayload: CustomerOutboxPayload = {
        ...currentPayload,
        outcome: 'UNKNOWN',
        accountName: resolved.accountName,
        companyName: resolved.companyName,
        taxId: resolved.taxId,
        hasEmail: Boolean(resolved.contactEmail),
        postAttemptStartedAt: now().toISOString(),
      };

      const armedOutbox = await repository.updateOutboxState({
        idempotencyKey: params.idempotencyKey,
        workerId: params.leaseOwnerId,
        status: OutboxEventStatus.PROCESSING,
        attempts: (params.lease.outbox.attempts ?? 0) + 1,
        releaseLock: false,
        payload: writeAheadPayload,
      });

      try {
        const created = await books.createCustomerContact(createPayload, {
          correlationId: params.correlationId,
          idempotencyKey: params.idempotencyKey,
        });

        let confirmed = false;
        try {
          const readBack = await books.getContactById(created.data.contactId, {
            correlationId: params.correlationId,
          });
          confirmed = Boolean(readBack.data?.contactId);
        } catch {
          confirmed = false;
        }

        if (!confirmed) {
          throw new ZohoApiRequestError(
            `Created Books customer ${created.data.contactId} could not be confirmed by read-back`,
            502,
            'ZOHO_BOOKS_CREATE_UNCONFIRMED',
            {
              httpStatus: null,
              endpoint: `/books/v3/contacts/${created.data.contactId}`,
              durationMs: 0,
              retryCount: 0,
              isUncertainOutcome: true,
            }
          );
        }

        const saved = await repository.upsertCustomer({
          crmCustomerId: params.input.crmAccountId,
          name: resolved.accountName,
          companyName: resolved.companyName,
          email: resolved.contactEmail,
          phone: resolved.contactPhone,
          taxId: resolved.taxId,
          currency: resolved.currency,
          zohoContactId: created.data.contactId,
          matchingStatus: CustomerMatchStatus.MATCHED,
          matchedAt: now(),
          matchFailureReason: null,
        });

        await completeOutbox(OutboxEventStatus.COMPLETED, {
          ...writeAheadPayload,
          outcome: 'COMPLETED',
          zohoContactId: created.data.contactId,
        }, { processedAt: now(), lastError: null });

        return {
          outcome: 'CREATED',
          creationOutcome: 'CREATED',
          idempotencyKey: params.idempotencyKey,
          dryRun: false,
          correlationId: params.correlationId,
          crmAccountId: params.input.crmAccountId,
          crmContactId: params.input.crmContactId ?? null,
          customerId: saved.id,
          zohoContactId: created.data.contactId,
          matchingStatus: CustomerMatchStatus.MATCHED,
          candidates: [],
        };
      } catch (postError) {
        const safeFailure =
          redactErrorMessage(
            postError instanceof Error ? postError : 'Books customer creation failed'
          ) ?? 'Books customer creation failed';

        // Definitive synchronous 4xx rejection from Books (except 408/429) -> safe FAILED
        if (isDefinitiveClientRejection(postError)) {
          const failedCustomer = await repository.upsertCustomer({
            crmCustomerId: params.input.crmAccountId,
            name: resolved.accountName,
            companyName: resolved.companyName,
            email: resolved.contactEmail,
            phone: resolved.contactPhone,
            taxId: resolved.taxId,
            currency: resolved.currency,
            matchingStatus: CustomerMatchStatus.SYNC_FAILED,
            matchFailureReason: safeFailure,
          });

          await completeOutbox(OutboxEventStatus.FAILED, {
            ...writeAheadPayload,
            outcome: 'FAILED',
          }, { lastError: safeFailure });

          return {
            outcome: 'SYNC_FAILED',
            creationOutcome: 'FAILED',
            idempotencyKey: params.idempotencyKey,
            dryRun: false,
            correlationId: params.correlationId,
            crmAccountId: params.input.crmAccountId,
            crmContactId: params.input.crmContactId ?? null,
            customerId: failedCustomer.id,
            zohoContactId: null,
            matchingStatus: CustomerMatchStatus.SYNC_FAILED,
            candidates: [],
            failureReason: safeFailure,
          };
        }

        // Uncertain outcome (timeout, dropped connection, 5xx/408/429): reconcile with bounded backoff, NEVER re-POST
        const reconciled = await reconcileCreateAfterUncertainty({
          contactName: createPayload.contact_name,
          companyName: createPayload.company_name ?? resolved.companyName,
          email: resolved.contactEmail,
          taxId: resolved.taxId,
          correlationId: params.correlationId,
        });

        finalizedOutbox = true;
        return finalizeReconciliationOutcome({
          input: params.input,
          leaseOwnerId: params.leaseOwnerId,
          correlationId: params.correlationId,
          idempotencyKey: params.idempotencyKey,
          organizationId: params.organizationId,
          dryRun: false,
          accountName: resolved.accountName,
          companyName: resolved.companyName,
          contactEmail: resolved.contactEmail,
          contactPhone: resolved.contactPhone,
          taxId: resolved.taxId,
          currency: resolved.currency,
          existingCustomer,
          outbox: armedOutbox,
          basePayload: writeAheadPayload,
          reconciled,
          initialErrorReason: safeFailure,
        });
      }
    } finally {
      if (!finalizedOutbox) {
        const latest = await repository.findOutboxByIdempotencyKey(params.idempotencyKey);
        const latestPayload = parseCustomerOutboxPayload(latest?.payload) ?? currentPayload;
        const preserveUnknown = latestPayload.outcome === 'UNKNOWN';
        await repository
          .updateOutboxState({
            idempotencyKey: params.idempotencyKey,
            workerId: params.leaseOwnerId,
            status: preserveUnknown ? OutboxEventStatus.PENDING : OutboxEventStatus.FAILED,
            payload: preserveUnknown ? latestPayload : { ...latestPayload, outcome: 'FAILED' },
            releaseLock: true,
            lastError:
              latest?.lastError ??
              (preserveUnknown ? 'Customer sync interrupted in UNKNOWN state' : 'Customer sync aborted'),
          })
          .catch(() => {});
      }
    }
  }

  return {
    async syncCustomer(input: CustomerSyncInput): Promise<CustomerSyncResult> {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const dryRun = Boolean(input.dryRun);
      const organizationId = await books.getOrganizationId(correlationId);
      const idempotencyKey = buildCustomerIdempotencyKey(organizationId, input.crmAccountId);

      if (dryRun) {
        return executeDryRun(input, correlationId, organizationId, idempotencyKey);
      }

      const leaseOwnerId = `${workerId}:${crypto.randomUUID()}`;
      const lease = await acquireLeaseWithBoundedWait({
        input,
        leaseOwnerId,
        correlationId,
        organizationId,
        idempotencyKey,
      });

      return executeLiveWithLease({
        input,
        leaseOwnerId,
        correlationId,
        organizationId,
        idempotencyKey,
        lease,
      });
    },

    async listAmbiguousCustomers() {
      if (!repository.listAmbiguousCustomers) return [];
      const rows = await repository.listAmbiguousCustomers();
      return rows.map((c) => ({
        customerId: c.id,
        crmAccountId: c.crmCustomerId,
        name: c.companyName ?? c.name,
        matchingStatus: c.matchingStatus,
        matchFailureReason: c.matchFailureReason,
        candidates: c.matchCandidates.map((m) => ({
          candidateZohoContactId: m.candidateZohoContactId,
          candidateName: m.candidateName,
          matchScore: m.matchScore.toString(),
          matchReason: m.matchReason,
          status: m.status,
        })),
      }));
    },

    async resolveCustomerMatch(input: {
      crmAccountId: string;
      candidateZohoContactId: string;
      resolvedBy?: string;
      notes?: string;
      correlationId?: string;
    }) {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const customer = await repository.findByCrmCustomerId(input.crmAccountId.trim());
      if (!customer) {
        throw new AppError(
          `Customer for CRM Account ${input.crmAccountId} was not found`,
          404,
          'CUSTOMER_NOT_FOUND'
        );
      }
      if (customer.matchingStatus !== CustomerMatchStatus.AMBIGUOUS) {
        throw new AppError(
          `Customer ${input.crmAccountId} has status ${customer.matchingStatus}, expected AMBIGUOUS`,
          409,
          'CUSTOMER_NOT_AMBIGUOUS'
        );
      }

      const pending = await repository.findCandidatesByCustomerId(customer.id);
      const selected = pending.find(
        (c) => c.candidateZohoContactId === input.candidateZohoContactId.trim()
      );
      if (!selected) {
        throw new AppError(
          `Pending match candidate ${input.candidateZohoContactId} not found for CRM Account ${input.crmAccountId}`,
          404,
          'MATCH_CANDIDATE_NOT_FOUND'
        );
      }

      const remoteContact = await books
        .getContactById(selected.candidateZohoContactId, { correlationId })
        .catch(() => null);
      if (!remoteContact?.data) {
        throw new AppError(
          `Zoho Books contact ${selected.candidateZohoContactId} could not be verified`,
          422,
          'BOOKS_CONTACT_NOT_FOUND'
        );
      }

      if (!repository.resolveMatchCandidate) {
        throw new AppError(
          'Customer match resolution repository is not configured',
          500,
          'MATCH_RESOLUTION_UNAVAILABLE'
        );
      }

      const organizationId = await books.getOrganizationId(correlationId);
      const updated = await repository.resolveMatchCandidate({
        customerId: customer.id,
        crmAccountId: input.crmAccountId.trim(),
        candidateZohoContactId: selected.candidateZohoContactId,
        organizationId,
        resolvedBy: input.resolvedBy?.trim() || 'operator',
        notes: input.notes?.trim() || null,
        now: now(),
      });

      return {
        resolved: true,
        correlationId,
        customerId: updated.id,
        crmAccountId: updated.crmCustomerId,
        zohoContactId: updated.zohoContactId,
        matchingStatus: updated.matchingStatus,
      };
    },
  };
}

export const customerSyncService = createCustomerSyncService();
