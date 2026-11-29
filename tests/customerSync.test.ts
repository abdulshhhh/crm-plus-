import {
  CustomerMatchStatus,
  MatchCandidateStatus,
  OAuthProvider,
  OutboxEventStatus,
  type Customer,
  type CustomerMatchCandidate,
  type OutboxEvent,
} from '@prisma/client';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../backend/src/app';
import type { ApiLogWriter } from '../backend/src/lib/apiLogWriter';
import type { TokenProvider } from '../backend/src/lib/zohoHttpClient';
import { createApiAuthMiddleware } from '../backend/src/middleware/auth';
import { createBooksClient } from '../backend/src/modules/books/booksClient';
import { createCrmClient } from '../backend/src/modules/crm/crmClient';
import {
  buildCustomerIdempotencyKey,
  createCustomerSyncService,
  parseCustomerOutboxPayload,
  type CustomerRepository,
} from '../backend/src/modules/customers/customerSyncService';
import { createFinanceRouter } from '../backend/src/modules/finance/finance.routes';
import { parseCustomerSyncCliArgs } from '../backend/src/scripts/syncDemoCustomer';

function makeTokenProvider(
  onRefresh?: () => void
): TokenProvider {
  return {
    async getValidAccessToken(provider, options) {
      if (options?.forceRefresh && onRefresh) {
        onRefresh();
      }
      return {
        connectionId: `conn_${provider.toLowerCase()}`,
        provider,
        accessToken: options?.forceRefresh ? 'refreshed-secret-token' : 'initial-secret-token',
        organizationId: provider === OAuthProvider.ZOHO_BOOKS ? '170000552713' : null,
        region: 'ae',
        apiBaseUrl:
          provider === OAuthProvider.CRM
            ? 'https://www.zohoapis.ae/crm/v7'
            : 'https://www.zohoapis.ae/books/v3',
        tokenExpiresAt: new Date(Date.now() + 3600_000),
        refreshed: Boolean(options?.forceRefresh),
      };
    },
  };
}

function createInMemoryCustomerRepo(initialCustomers: Customer[] = []): CustomerRepository & {
  customersByCrmId: Map<string, Customer>;
  candidatesByCustomerId: Map<string, CustomerMatchCandidate[]>;
  outboxByKey: Map<string, OutboxEvent>;
} {
  const customersByCrmId = new Map<string, Customer>();
  const candidatesByCustomerId = new Map<string, CustomerMatchCandidate[]>();
  const outboxByKey = new Map<string, OutboxEvent>();
  let seq = 1;
  let outboxSeq = 1;

  for (const c of initialCustomers) {
    if (c.crmCustomerId) {
      customersByCrmId.set(c.crmCustomerId, { ...c });
    }
  }

  return {
    customersByCrmId,
    candidatesByCustomerId,
    outboxByKey,
    async findByCrmCustomerId(crmCustomerId) {
      return customersByCrmId.get(crmCustomerId) ?? null;
    },
    async findCandidatesByCustomerId(customerId) {
      return (candidatesByCustomerId.get(customerId) ?? []).filter(
        (c) => c.status === MatchCandidateStatus.PENDING
      );
    },
    async findOutboxByIdempotencyKey(idempotencyKey) {
      return outboxByKey.get(idempotencyKey) ?? null;
    },
    async acquireSyncLease(input) {
      // Atomic synchronous check-and-set simulating PostgreSQL pg_advisory_xact_lock
      const existingOutbox = outboxByKey.get(input.idempotencyKey) ?? null;
      const existingCustomer = customersByCrmId.get(input.crmAccountId) ?? null;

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

      const nextPayload = {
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
      const row: OutboxEvent = {
        id: existingOutbox?.id ?? `outbox_${outboxSeq++}`,
        aggregateType: 'Customer',
        aggregateId: input.crmAccountId,
        eventType: 'ZOHO_BOOKS_CUSTOMER_CREATE',
        idempotencyKey: input.idempotencyKey,
        correlationId: initialCorrelationId,
        payload: nextPayload as unknown as Prisma.JsonValue,
        status: OutboxEventStatus.PROCESSING,
        attempts: existingOutbox?.attempts ?? 0,
        maxAttempts: input.maxAttempts,
        nextRetryAt: existingOutbox?.nextRetryAt ?? null,
        lockedAt: input.now,
        lockedBy: input.workerId,
        lockExpiresAt,
        processedAt: existingOutbox?.processedAt ?? null,
        lastError: existingOutbox?.lastError ?? null,
        createdAt: existingOutbox?.createdAt ?? input.now,
        updatedAt: input.now,
      };

      outboxByKey.set(input.idempotencyKey, row);

      return {
        acquired: true,
        holderWorkerId: input.workerId,
        lockExpiresAt,
        outbox: row,
        previousOutbox: existingOutbox,
        customer: existingCustomer,
      };
    },
    async updateOutboxState(input) {
      const current = outboxByKey.get(input.idempotencyKey);
      if (!current) {
        throw new Error(`Missing outbox ${input.idempotencyKey}`);
      }
      if (current.lockedBy !== null && current.lockedBy !== input.workerId) {
        return current;
      }
      const releaseLock = input.releaseLock ?? input.status !== OutboxEventStatus.PROCESSING;
      const updated: OutboxEvent = {
        ...current,
        status: input.status,
        payload: input.payload as unknown as Prisma.JsonValue,
        attempts: input.attempts ?? current.attempts,
        nextRetryAt: input.nextRetryAt !== undefined ? input.nextRetryAt : current.nextRetryAt,
        processedAt: input.processedAt !== undefined ? input.processedAt : current.processedAt,
        lastError: input.lastError !== undefined ? input.lastError : current.lastError,
        lockedBy: releaseLock ? null : current.lockedBy,
        lockedAt: releaseLock ? null : current.lockedAt,
        lockExpiresAt: releaseLock ? null : current.lockExpiresAt,
        updatedAt: new Date(),
      };
      outboxByKey.set(input.idempotencyKey, updated);
      return updated;
    },
    async upsertCustomer(data) {
      const existing = customersByCrmId.get(data.crmCustomerId);
      const now = new Date();
      const row: Customer = {
        id: existing?.id ?? `cust_${seq++}`,
        name: data.name,
        email: data.email,
        phone: data.phone,
        companyName: data.companyName,
        crmCustomerId: data.crmCustomerId,
        zohoContactId:
          data.zohoContactId !== undefined
            ? data.zohoContactId
            : existing?.zohoContactId ?? null,
        taxId: data.taxId,
        currency: data.currency,
        matchingStatus: data.matchingStatus,
        matchedAt: data.matchedAt !== undefined ? data.matchedAt : existing?.matchedAt ?? null,
        matchFailureReason: data.matchFailureReason ?? null,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      customersByCrmId.set(data.crmCustomerId, row);
      return row;
    },
    async replacePendingCandidates(customerId, candidates) {
      const now = new Date();
      const rows: CustomerMatchCandidate[] = candidates.map((c, idx) => ({
        id: `cand_${customerId}_${idx + 1}`,
        customerId,
        candidateZohoContactId: c.candidateZohoContactId,
        candidateName: c.candidateName,
        candidateEmail: c.candidateEmail ?? null,
        candidateTaxId: c.candidateTaxId ?? null,
        matchScore: new Prisma.Decimal(c.matchScore),
        matchReason: c.matchReason,
        status: MatchCandidateStatus.PENDING,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNotes: null,
        createdAt: now,
        updatedAt: now,
      }));
      candidatesByCustomerId.set(customerId, rows);
      return rows;
    },
  };
}

function makeStandardCrmAccountAndContactFetch(options: {
  taxId?: string;
  accountName?: string;
  booksHandler: (url: string, init?: RequestInit) => Promise<Response> | Response;
}) {
  const accountName = options.accountName ?? 'Complyance Demo Technologies';

  return vi.fn<typeof fetch>(async (url, init) => {
    const target = String(url);

    if (target.endsWith('/crm/v7/Accounts/8626000000266001')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '8626000000266001',
              Account_Name: accountName,
              Billing_City: 'Dubai',
              Billing_Country: 'United Arab Emirates',
              ...(options.taxId ? { TRN_Number: options.taxId } : {}),
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (target.endsWith('/crm/v7/Contacts/8626000000267001')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: '8626000000267001',
              First_Name: 'Alex',
              Last_Name: 'Morgan',
              Full_Name: 'Alex Morgan',
              Email: 'alex.morgan.demo@complyance-demo.invalid',
              Phone: '+971-50-000-0199',
            },
          ],
        }),
        { status: 200 }
      );
    }

    if (target.includes('/books/v3/')) {
      return options.booksHandler(target, init);
    }

    throw new Error(`Unexpected URL: ${target}`);
  });
}

describe('Zoho Books Customer Synchronization', () => {
  const apiLogWriter: ApiLogWriter = { async write() {} };

  it('1. finds and verifies existing CRM Account <-> Books Contact mapping in DB without creating', async () => {
    const now = new Date();
    const repo = createInMemoryCustomerRepo([
      {
        id: 'cust_existing_1',
        name: 'Complyance Demo Technologies',
        email: null,
        phone: null,
        companyName: 'Complyance Demo Technologies',
        crmCustomerId: '8626000000266001',
        zohoContactId: 'books_contact_999',
        taxId: null,
        currency: 'AED',
        matchingStatus: CustomerMatchStatus.MATCHED,
        matchedAt: now,
        matchFailureReason: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    const postCalls: string[] = [];
    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (url, init) => {
        if (init?.method === 'POST') postCalls.push(url);
        if (url.includes('/books/v3/contacts/books_contact_999')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_contact_999',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(result.outcome).toBe('EXISTING_MAPPING');
    expect(result.zohoContactId).toBe('books_contact_999');
    expect(postCalls).toEqual([]);
  });

  it('2. auto-matches by exact tax registration number when available', async () => {
    const repo = createInMemoryCustomerRepo();
    const postCalls: string[] = [];

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      taxId: '100-4567890-0003',
      booksHandler: (url, init) => {
        if (init?.method === 'POST') postCalls.push(url);
        if (url.includes('/books/v3/contacts?')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contacts: [
                {
                  contact_id: 'books_tax_match_1',
                  contact_name: 'Complyance Demo Tech LLC',
                  company_name: 'Complyance Demo Tech LLC',
                  tax_reg_no: '10045678900003',
                  contact_type: 'customer',
                  status: 'active',
                },
              ],
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(result.outcome).toBe('MATCHED_BY_TAX_ID');
    expect(result.zohoContactId).toBe('books_tax_match_1');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.MATCHED);
    expect(repo.customersByCrmId.get('8626000000266001')?.zohoContactId).toBe('books_tax_match_1');
    expect(postCalls).toEqual([]);
  });

  it('3. treats a single normalized company-name match as a candidate requiring manual resolution without auto-linking or creating', async () => {
    const repo = createInMemoryCustomerRepo();
    const postCalls: string[] = [];

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (url, init) => {
        if (init?.method === 'POST') postCalls.push(url);
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            contacts: [
              {
                contact_id: 'books_name_cand_1',
                contact_name: 'complyance demo technologies',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
                status: 'active',
              },
            ],
          }),
          { status: 200 }
        );
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(result.outcome).toBe('CANDIDATE_MATCH_MANUAL_RESOLUTION');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.AMBIGUOUS);
    expect(result.zohoContactId).toBeNull();
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].candidateZohoContactId).toBe('books_name_cand_1');
    expect(repo.customersByCrmId.get('8626000000266001')?.zohoContactId).toBeNull();
    expect(postCalls).toEqual([]);
  });

  it('4. persists all candidates and blocks creation when multiple ambiguous candidates match', async () => {
    const repo = createInMemoryCustomerRepo();
    const postCalls: string[] = [];

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (url, init) => {
        if (init?.method === 'POST') postCalls.push(url);
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            contacts: [
              {
                contact_id: 'books_amb_1',
                contact_name: 'Complyance Demo Technologies',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
              },
              {
                contact_id: 'books_amb_2',
                contact_name: 'Complyance Demo Technologies!',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
              },
            ],
          }),
          { status: 200 }
        );
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(result.outcome).toBe('AMBIGUOUS_MANUAL_RESOLUTION');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.AMBIGUOUS);
    expect(result.zohoContactId).toBeNull();
    expect(result.candidates).toHaveLength(2);
    expect(repo.candidatesByCustomerId.get(result.customerId!)?.length).toBe(2);
    expect(postCalls).toEqual([]);
  });

  it('5. creates Books customer with distinct customer & contact-person fields and no fabricated TRN when no match exists', async () => {
    const repo = createInMemoryCustomerRepo();
    let capturedCreateBody: Record<string, unknown> | undefined;
    const apiLogs: unknown[] = [];

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (url, init) => {
        if (init?.method === 'GET' && url.includes('/books/v3/contacts/books_created_101')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_created_101',
                contact_name: 'Complyance Demo Technologies',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
                currency_code: 'AED',
                status: 'active',
                contact_persons: [
                  {
                    first_name: 'Alex',
                    last_name: 'Morgan',
                    email: 'alex.morgan.demo@complyance-demo.invalid',
                    phone: '+971-50-000-0199',
                    is_primary_contact: true,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/contacts?')) {
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }
        if (init?.method === 'POST' && url.includes('/books/v3/contacts?')) {
          capturedCreateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_created_101',
                contact_name: 'Complyance Demo Technologies',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
                currency_code: 'AED',
                status: 'active',
              },
            }),
            { status: 201 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write(e) { apiLogs.push(e); } },
      }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter: { async write(e) { apiLogs.push(e); } },
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      currency: 'AED',
    });

    expect(result.outcome).toBe('CREATED');
    expect(result.zohoContactId).toBe('books_created_101');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.MATCHED);

    // Customer-level vs contact-person-level separation & no fabricated TRN
    expect(capturedCreateBody).toMatchObject({
      contact_name: 'Complyance Demo Technologies',
      company_name: 'Complyance Demo Technologies',
      contact_type: 'customer',
      currency_code: 'AED',
      billing_address: {
        city: 'Dubai',
        country: 'United Arab Emirates',
      },
      contact_persons: [
        {
          first_name: 'Alex',
          last_name: 'Morgan',
          email: 'alex.morgan.demo@complyance-demo.invalid',
          phone: '+971-50-000-0199',
          is_primary_contact: true,
        },
      ],
    });
    expect(capturedCreateBody?.tax_reg_no).toBeUndefined();
    expect(JSON.stringify(apiLogs)).not.toContain('initial-secret-token');
    expect(JSON.stringify(apiLogs)).not.toContain('alex.morgan.demo@complyance-demo.invalid');
  });

  it('6. prevents duplicate creation across concurrent calls and keeps dry-run write-free', async () => {
    const repo = createInMemoryCustomerRepo();
    let postCount = 0;

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: async (url, init) => {
        if (init?.method === 'GET' && url.includes('/books/v3/contacts/books_dedup_1')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_dedup_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 200 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/contacts?')) {
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }
        if (init?.method === 'POST' && url.includes('/books/v3/contacts?')) {
          postCount += 1;
          await new Promise((r) => setTimeout(r, 15));
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_dedup_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 201 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    // Dry-run never posts or mutates DB
    const dry = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      dryRun: true,
    });
    expect(dry.outcome).toBe('DRY_RUN_CREATE_PLANNED');
    expect(dry.plannedCreatePreview?.contact_name).toBe('Complyance Demo Technologies');
    expect(dry.plannedCreatePreview?.primaryContactName).toBe('Alex Morgan');
    expect(postCount).toBe(0);
    expect(repo.customersByCrmId.size).toBe(0);

    // Concurrent calls result in single POST
    const [r1, r2] = await Promise.all([
      service.syncCustomer({ crmAccountId: '8626000000266001', crmContactId: '8626000000267001' }),
      service.syncCustomer({ crmAccountId: '8626000000266001', crmContactId: '8626000000267001' }),
    ]);

    expect(postCount).toBe(1);
    expect(r1.zohoContactId).toBe('books_dedup_1');
    expect(r2.zohoContactId).toBe('books_dedup_1');
  });

  it('7a. marks UNKNOWN on timeout + 0 immediate results, avoids re-POST, and reconciles when customer appears on a later attempt', async () => {
    const repo = createInMemoryCustomerRepo();
    const observedDelays: number[] = [];
    const reconciliationSearchParams: Array<Record<string, string | null>> = [];
    let postCalls = 0;
    let booksGetAttempt = 0;

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      taxId: '100999888777666',
      booksHandler: (url, init) => {
        if (init?.method === 'GET') {
          booksGetAttempt += 1;
          const parsed = new URL(url);
          if (postCalls > 0) {
            reconciliationSearchParams.push({
              search_text: parsed.searchParams.get('search_text'),
              company_name: parsed.searchParams.get('company_name'),
              email: parsed.searchParams.get('email'),
            });
          }

          // First 2 GETs are pre-create TRN + company name searches -> not found.
          // Attempt 1 of post-timeout reconciliation (all identifying queries) -> still 0 results!
          // Attempt 2 of reconciliation (after delay) -> customer found by email!
          const returnFoundOnSecondReconcileAttempt =
            postCalls === 1 &&
            reconciliationSearchParams.length >= 5 &&
            parsed.searchParams.get('email') === 'alex.morgan.demo@complyance-demo.invalid';

          if (returnFoundOnSecondReconcileAttempt) {
            return new Response(
              JSON.stringify({
                code: 0,
                message: 'success',
                contacts: [
                  {
                    contact_id: 'books_appeared_on_attempt_2',
                    contact_name: 'Complyance Demo Technologies',
                    company_name: 'Complyance Demo Technologies',
                    contact_type: 'customer',
                    status: 'active',
                  },
                ],
              }),
              { status: 200 }
            );
          }

          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }

        if (init?.method === 'POST') {
          postCalls += 1;
          const timeoutErr = new Error('The operation was aborted due to timeout');
          timeoutErr.name = 'AbortError';
          throw timeoutErr;
        }

        throw new Error('Unexpected Books call');
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
      reconciliationMaxAttempts: 3,
      reconciliationDelaysMs: [250, 750],
      sleep: async (ms) => {
        observedDelays.push(ms);
      },
    });

    const correlationId = 'corr-reconcile-attempt-2';
    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      correlationId,
    });

    expect(postCalls).toBe(1); // NEVER retried POST after timeout + 0 immediate results
    expect(booksGetAttempt).toBeGreaterThanOrEqual(6);
    expect(observedDelays).toEqual([250]); // Bounded delay ran between attempt 1 and attempt 2
    expect(
      reconciliationSearchParams.some(
        (p) => p.email === 'alex.morgan.demo@complyance-demo.invalid'
      )
    ).toBe(true);
    expect(
      reconciliationSearchParams.some((p) => p.search_text === '100999888777666')
    ).toBe(true);
    expect(
      reconciliationSearchParams.some((p) => p.company_name === 'Complyance Demo Technologies')
    ).toBe(true);

    expect(result.outcome).toBe('RECONCILED_AFTER_TIMEOUT');
    expect(result.creationOutcome).toBe('RECONCILED');
    expect(result.reconciliationAttempts).toBe(2);
    expect(result.idempotencyKey).toBe(
      buildCustomerIdempotencyKey('170000552713', '8626000000266001')
    );
    expect(result.zohoContactId).toBe('books_appeared_on_attempt_2');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.MATCHED);

    const outbox = repo.outboxByKey.get(result.idempotencyKey!);
    expect(outbox?.status).toBe(OutboxEventStatus.COMPLETED);
    expect(outbox?.lockedBy).toBeNull();
    expect(outbox?.correlationId).toBe(correlationId);
  });

  it('7b. retains UNKNOWN / PENDING when undiscoverable after all reconciliation attempts and blocks duplicate POST on retry', async () => {
    const repo = createInMemoryCustomerRepo();
    const observedDelays: number[] = [];
    let postCalls = 0;
    let shouldAppearLater = false;

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (_url, init) => {
        if (init?.method === 'GET') {
          if (shouldAppearLater) {
            return new Response(
              JSON.stringify({
                code: 0,
                message: 'success',
                contacts: [
                  {
                    contact_id: 'books_found_on_manual_reconcile',
                    contact_name: 'Complyance Demo Technologies',
                    company_name: 'Complyance Demo Technologies',
                    contact_type: 'customer',
                    status: 'active',
                  },
                ],
              }),
              { status: 200 }
            );
          }
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }

        if (init?.method === 'POST') {
          postCalls += 1;
          // Simulate socket connection failure after sending request (httpStatus === null)
          throw new TypeError('fetch failed: ECONNRESET');
        }

        throw new Error('Unexpected Books call');
      },
    });

    const crmClient = createCrmClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter,
    });
    const booksClient = createBooksClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter,
      sleep: async () => {},
    });

    const worker1 = createCustomerSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      workerId: 'backend-worker-1',
      reconciliationMaxAttempts: 3,
      reconciliationDelaysMs: [100, 300],
      sleep: async (ms) => {
        observedDelays.push(ms);
      },
    });

    const firstCorrId = 'corr-uncertain-initial';
    const first = await worker1.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      correlationId: firstCorrId,
    });

    expect(postCalls).toBe(1);
    expect(observedDelays).toEqual([100, 300]);
    expect(first.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(first.creationOutcome).toBe('UNKNOWN');
    expect(first.reconciliationAttempts).toBe(3);
    expect(first.zohoContactId).toBeNull();
    expect(first.matchingStatus).toBe(CustomerMatchStatus.SYNC_FAILED);

    const expectedKey = 'books-customer:170000552713:8626000000266001';
    expect(first.idempotencyKey).toBe(expectedKey);

    const outboxAfterFirst = repo.outboxByKey.get(expectedKey);
    expect(outboxAfterFirst?.status).toBe(OutboxEventStatus.PENDING);
    expect(outboxAfterFirst?.correlationId).toBe(firstCorrId);
    expect(outboxAfterFirst?.lockedBy).toBeNull();
    expect(parseCustomerOutboxPayload(outboxAfterFirst?.payload)?.outcome).toBe('UNKNOWN');

    // Second simulated backend worker runs while earlier creation outcome is still UNKNOWN (0 matches)
    const worker2 = createCustomerSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      workerId: 'backend-worker-2',
      reconciliationMaxAttempts: 2,
      reconciliationDelaysMs: [50],
      sleep: async () => {},
    });

    // Even dry-run inspects reconciliation instead of planning a duplicate create
    const dryWhileUnknown = await worker2.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      dryRun: true,
    });
    expect(dryWhileUnknown.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(postCalls).toBe(1);

    // Live execution while UNKNOWN still refuses to call POST /contacts
    const secondWhileStillMissing = await worker2.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      correlationId: 'corr-reconcile-2',
    });
    expect(postCalls).toBe(1); // CRITICAL: NEVER creates a second customer while UNKNOWN
    expect(secondWhileStillMissing.outcome).toBe('UNKNOWN_PENDING_RECONCILIATION');
    expect(secondWhileStillMissing.creationOutcome).toBe('UNKNOWN');

    // Later scheduled reconciliation discovers the delayed customer and closes UNKNOWN -> COMPLETED without POST
    shouldAppearLater = true;
    const thirdReconciled = await worker2.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
      correlationId: 'corr-reconcile-3',
    });
    expect(postCalls).toBe(1);
    expect(thirdReconciled.outcome).toBe('RECONCILED_AFTER_TIMEOUT');
    expect(thirdReconciled.zohoContactId).toBe('books_found_on_manual_reconcile');
    expect(repo.outboxByKey.get(expectedKey)?.status).toBe(OutboxEventStatus.COMPLETED);
  });

  it('7c. enforces cross-process concurrency protection across two competing backend worker instances', async () => {
    const repo = createInMemoryCustomerRepo();
    let postCount = 0;

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: async (url, init) => {
        if (init?.method === 'GET' && url.includes('/books/v3/contacts/books_worker_win_1')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_worker_win_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 200 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/contacts?')) {
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }
        if (init?.method === 'POST' && url.includes('/books/v3/contacts?')) {
          postCount += 1;
          await new Promise((r) => setTimeout(r, 20));
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_worker_win_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 201 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const crmClient = createCrmClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter,
    });
    const booksClient = createBooksClient({
      tokenProvider: makeTokenProvider(),
      fetchImpl: fetchMock,
      apiLogWriter,
      sleep: async () => {},
    });

    // Two independent service instances with distinct workerIds sharing the durable repository
    const workerProcessA = createCustomerSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      workerId: 'process-A-pid-1001',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });
    const workerProcessB = createCustomerSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      workerId: 'process-B-pid-1002',
      lockWaitMaxAttempts: 30,
      lockWaitDelayMs: 5,
    });

    const [resA, resB] = await Promise.all([
      workerProcessA.syncCustomer({
        crmAccountId: '8626000000266001',
        crmContactId: '8626000000267001',
      }),
      workerProcessB.syncCustomer({
        crmAccountId: '8626000000266001',
        crmContactId: '8626000000267001',
      }),
    ]);

    expect(postCount).toBe(1);
    expect([resA.outcome, resB.outcome].sort()).toEqual(['CREATED', 'EXISTING_MAPPING']);
    expect(resA.zohoContactId).toBe('books_worker_win_1');
    expect(resB.zohoContactId).toBe('books_worker_win_1');

    // Also prove active foreign lease rejects when wait budget expires without issuing POST
    const key = 'books-customer:170000552713:8626000000266001';
    const existingOutbox = repo.outboxByKey.get(key)!;
    repo.outboxByKey.set(key, {
      ...existingOutbox,
      status: OutboxEventStatus.PROCESSING,
      lockedBy: 'crashed-but-unexpired-worker',
      lockExpiresAt: new Date(Date.now() + 60_000),
    });

    const workerImpatient = createCustomerSyncService({
      crm: crmClient,
      books: booksClient,
      repository: repo,
      workerId: 'process-C-pid-1003',
      lockWaitMaxAttempts: 2,
      lockWaitDelayMs: 1,
    });

    await expect(
      workerImpatient.syncCustomer({
        crmAccountId: '8626000000266001',
        crmContactId: '8626000000267001',
      })
    ).rejects.toThrow(/currently locked/);
    expect(postCount).toBe(1);
  });

  it('8. persists SYNC_FAILED and handles 401 refresh / 429 rate-limit retries cleanly on failed creation', async () => {
    const repo = createInMemoryCustomerRepo();
    let refreshed = false;
    let getAttempts = 0;

    const tokenProvider = makeTokenProvider(() => {
      refreshed = true;
    });

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (_url, init) => {
        if (init?.method === 'GET') {
          getAttempts += 1;
          if (getAttempts === 1) {
            return new Response(JSON.stringify({ code: 57, message: 'Invalid token' }), {
              status: 401,
            });
          }
          if (getAttempts === 2) {
            return new Response(JSON.stringify({ code: 429, message: 'Rate limit exceeded' }), {
              status: 429,
              headers: { 'Retry-After': '0' },
            });
          }
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }

        if (init?.method === 'POST') {
          return new Response(
            JSON.stringify({ code: 3001, message: 'Duplicate customer or validation failure' }),
            { status: 400 }
          );
        }

        throw new Error('Unexpected Books call');
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider, fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider,
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const result = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(refreshed).toBe(true);
    expect(getAttempts).toBe(3);
    expect(result.outcome).toBe('SYNC_FAILED');
    expect(result.matchingStatus).toBe(CustomerMatchStatus.SYNC_FAILED);
    expect(result.failureReason).toContain('Duplicate customer or validation failure');
    expect(repo.customersByCrmId.get('8626000000266001')?.matchingStatus).toBe(
      CustomerMatchStatus.SYNC_FAILED
    );
  });

  it('9. supports idempotent repeated execution and defaults CLI args to dry-run', async () => {
    const repo = createInMemoryCustomerRepo();
    let postCount = 0;

    const fetchMock = makeStandardCrmAccountAndContactFetch({
      booksHandler: (url, init) => {
        if (init?.method === 'GET' && url.includes('/books/v3/contacts/books_created_101')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_created_101',
                contact_name: 'Complyance Demo Technologies',
                company_name: 'Complyance Demo Technologies',
                contact_type: 'customer',
                currency_code: 'AED',
                status: 'active',
                contact_persons: [
                  {
                    first_name: 'Alex',
                    last_name: 'Morgan',
                    email: 'alex.morgan.demo@complyance-demo.invalid',
                    phone: '+971-50-000-0199',
                    is_primary_contact: true,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/contacts?')) {
          return new Response(JSON.stringify({ code: 0, message: 'success', contacts: [] }), {
            status: 200,
          });
        }
        if (init?.method === 'POST') {
          postCount += 1;
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_idem_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 201 }
          );
        }
        if (init?.method === 'GET' && url.includes('/books/v3/contacts/books_idem_1')) {
          return new Response(
            JSON.stringify({
              code: 0,
              message: 'success',
              contact: {
                contact_id: 'books_idem_1',
                contact_name: 'Complyance Demo Technologies',
                status: 'active',
              },
            }),
            { status: 200 }
          );
        }
        throw new Error(`Unexpected Books call: ${url}`);
      },
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({
        tokenProvider: makeTokenProvider(),
        fetchImpl: fetchMock,
        apiLogWriter,
        sleep: async () => {},
      }),
      repository: repo,
    });

    const first = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });
    const second = await service.syncCustomer({
      crmAccountId: '8626000000266001',
      crmContactId: '8626000000267001',
    });

    expect(postCount).toBe(1);
    expect(first.outcome).toBe('CREATED');
    expect(second.outcome).toBe('EXISTING_MAPPING');
    expect(second.zohoContactId).toBe('books_idem_1');

    expect(parseCustomerSyncCliArgs([], {})).toEqual({ dryRun: true });
    expect(parseCustomerSyncCliArgs(['--dry-run'], { npm_config_execute: 'true' })).toEqual({
      dryRun: true,
    });
    expect(parseCustomerSyncCliArgs(['--execute'], {})).toEqual({ dryRun: false });
    expect(
      parseCustomerSyncCliArgs(
        ['--account-id=acc_dual_1', '--contact-id=con_dual_1', '--execute'],
        {}
      )
    ).toEqual({
      dryRun: false,
      accountId: 'acc_dual_1',
      contactId: 'con_dual_1',
    });
    expect(parseCustomerSyncCliArgs(['--account-id', 'acc_dual_1'], {})).toEqual({
      dryRun: true,
      accountId: 'acc_dual_1',
    });
    expect(() => parseCustomerSyncCliArgs(['--contact-id=con_dual_1'], {})).toThrow(
      '--contact-id requires --account-id'
    );
    expect(() => parseCustomerSyncCliArgs(['--account-id='], {})).toThrow(
      '--account-id requires a non-empty value'
    );
  });

  it('10. supports authorized manual resolution of AMBIGUOUS customer match candidates', async () => {
    const repo = createInMemoryCustomerRepo();
    const ambCustomer: Customer = {
      id: 'cust_amb_resolve',
      name: 'Emerald Energy Engineering',
      email: null,
      phone: null,
      companyName: 'Emerald Energy Engineering',
      crmCustomerId: 'crm_acc_amb_1',
      zohoContactId: null,
      taxId: null,
      currency: 'AED',
      matchingStatus: CustomerMatchStatus.AMBIGUOUS,
      matchedAt: null,
      matchFailureReason: 'Multiple candidates',
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    repo.customersByCrmId.set('crm_acc_amb_1', ambCustomer);
    const cands: CustomerMatchCandidate[] = [
      {
        id: 'cand_1',
        customerId: ambCustomer.id,
        candidateZohoContactId: 'b_cand_1',
        candidateName: 'Emerald Energy Engineering - Branch A',
        candidateEmail: null,
        candidateTaxId: null,
        matchScore: new Prisma.Decimal('85.00'),
        matchReason: 'multiple_normalized_company_name_candidates',
        status: MatchCandidateStatus.PENDING,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNotes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: 'cand_2',
        customerId: ambCustomer.id,
        candidateZohoContactId: 'b_cand_2',
        candidateName: 'Emerald Energy Engineering - Branch B',
        candidateEmail: null,
        candidateTaxId: null,
        matchScore: new Prisma.Decimal('85.00'),
        matchReason: 'multiple_normalized_company_name_candidates',
        status: MatchCandidateStatus.PENDING,
        resolvedBy: null,
        resolvedAt: null,
        resolutionNotes: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    repo.candidatesByCustomerId.set(ambCustomer.id, cands);

    repo.listAmbiguousCustomers = async () => [
      { ...ambCustomer, matchCandidates: cands.filter((c) => c.status === MatchCandidateStatus.PENDING) },
    ];
    repo.resolveMatchCandidate = async (params) => {
      for (const c of cands) {
        c.status =
          c.candidateZohoContactId === params.candidateZohoContactId
            ? MatchCandidateStatus.APPROVED
            : MatchCandidateStatus.REJECTED;
        c.resolvedBy = params.resolvedBy;
        c.resolvedAt = params.now;
      }
      ambCustomer.zohoContactId = params.candidateZohoContactId;
      ambCustomer.matchingStatus = CustomerMatchStatus.MANUALLY_RESOLVED;
      ambCustomer.matchedAt = params.now;
      ambCustomer.matchFailureReason = null;
      return ambCustomer;
    };

    const fetchMock = vi.fn<typeof fetch>(async (url) => {
      if (String(url).includes('/books/v3/contacts/b_cand_1')) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: 'success',
            contact: { contact_id: 'b_cand_1', contact_name: 'Emerald Energy Engineering - Branch A', status: 'active' },
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected call: ${url}`);
    });

    const service = createCustomerSyncService({
      crm: createCrmClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      books: createBooksClient({ tokenProvider: makeTokenProvider(), fetchImpl: fetchMock, apiLogWriter }),
      repository: repo,
    });

    const app = request(
      createApp({
        financeRouter: createFinanceRouter({
          customerSync: service,
          authMiddleware: createApiAuthMiddleware(() => 'op-secret'),
        }),
      })
    );

    const listRes = await app.get('/api/finance/customers/ambiguous');
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(1);
    expect(listRes.body.items[0].candidates).toHaveLength(2);

    const unauth = await app
      .post('/api/finance/customers/crm_acc_amb_1/resolve-match')
      .send({ candidateZohoContactId: 'b_cand_1' });
    expect(unauth.status).toBe(401);

    const resolved = await app
      .post('/api/finance/customers/crm_acc_amb_1/resolve-match')
      .set('Authorization', 'Bearer op-secret')
      .send({ candidateZohoContactId: 'b_cand_1', resolvedBy: 'finance-lead' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.matchingStatus).toBe(CustomerMatchStatus.MANUALLY_RESOLVED);
    expect(resolved.body.zohoContactId).toBe('b_cand_1');
    expect(cands[0].status).toBe(MatchCandidateStatus.APPROVED);
    expect(cands[1].status).toBe(MatchCandidateStatus.REJECTED);
  });
});
