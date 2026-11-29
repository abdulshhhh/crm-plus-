import crypto from 'node:crypto';
import {
  CustomerMatchStatus,
  DealIntegrationStatus,
  OutboxEventStatus,
  Prisma,
  SalesOrderStatus,
  TaxMode,
  type Customer,
  type Deal,
  type OutboxEvent,
  type ProductMapping,
  type SalesOrder,
} from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage } from '../../lib/redaction';
import { runWithZohoLogContext, ZohoApiRequestError } from '../../lib/zohoHttpClient';
import { AppError } from '../../middleware/errorHandler';
import {
  createBooksClient,
  type BooksItemDetailRecord,
  type BooksSalesOrderCustomFieldMeta,
  type BooksSalesOrderRecord,
  type BooksTaxConfigSummary,
  type BooksTaxRecord,
  type CreateBooksSalesOrderPayload,
} from '../books/booksClient';
import { createCrmClient, type CrmRecord } from '../crm/crmClient';
import {
  calculateContractTotals,
  calculateMilestoneSchedule,
  DEMO_BILLING_ALLOCATION_DISCLAIMER,
  roundCurrency,
  toDecimal,
  type TaxModeValue,
} from '../finance/financialCalculator';

const DEFAULT_RECONCILIATION_MAX_ATTEMPTS = 3;
const DEFAULT_RECONCILIATION_DELAYS_MS = [500, 1500, 3000];
const DEFAULT_LEASE_DURATION_MS = 60_000;
const DEFAULT_LOCK_WAIT_MAX_ATTEMPTS = 40;
const DEFAULT_LOCK_WAIT_DELAY_MS = 150;
const DEFAULT_OUTBOX_MAX_ATTEMPTS = 10;

export const SIMULATED_VAT_ITEM_NAME = 'Demo-only VAT simulation (not a tax)';
export const SIMULATED_VAT_OTHER_CHARGES_ACCOUNT_ID = '12406000000000475';
export const DEMO_SIMULATION_DISCLAIMER =
  'DEMO-ONLY BILLING SIMULATION (NOT STATUTORY VAT): Zoho Books organization 170000552713 has UAE VAT disabled and no TRN. The separate line "Demo-only VAT simulation (not a tax)" (AED 6,000.00) models a 5% gross demo billing total of AED 126,000.00 while preserving contract service revenue separately at AED 120,000.00. No VAT tax_id or TRN is claimed; this is not a UAE Tax Invoice.';

export const EXPLICIT_DEMO_PRODUCT_MAPPING = {
  crmProductCode: 'COMPLY-DEMO-ERP-001',
  crmProductId: '8626000000264006',
  crmProductName: 'ERP Implementation Services',
  zohoItemId: '12406000000006149',
  zohoItemName: 'ERP Implementation Services',
  defaultUnitPrice: '120000.00',
  currency: 'AED',
} as const;

export type SalesOrderSyncOutcome =
  | 'EXISTING_MAPPING'
  | 'CREATED'
  | 'RECONCILED_AFTER_TIMEOUT'
  | 'UNKNOWN_PENDING_RECONCILIATION'
  | 'DRY_RUN_CREATE_PLANNED'
  | 'BLOCKED_TAX_CONFIG'
  | 'BLOCKED_TAX_MODE_MISMATCH'
  | 'BLOCKED_PRODUCT_MAPPING'
  | 'BLOCKED_PRECONDITION'
  | 'SYNC_FAILED';

export type SalesOrderCreationState =
  | 'UNKNOWN'
  | 'CREATED'
  | 'RECONCILED'
  | 'FAILED'
  | 'NOT_ATTEMPTED';

export interface SalesOrderSyncInput {
  crmDealId: string;
  vatRate?: string;
  taxMode?: TaxModeValue;
  dryRun?: boolean;
  /** Reuse and verify an existing Books order only; never issue a create POST. */
  reconcileOnly?: boolean;
  correlationId?: string;
  ensureDemoMapping?: boolean;
}

export interface FinancialBreakdownSummary {
  taxMode: TaxModeValue;
  subtotalAmount: string;
  vatRate: string;
  vatAmount: string;
  simulatedVatRate: string;
  simulatedVatAmount: string;
  totalAmount: string;
  currency: string;
}

export interface MilestonePreviewItem {
  sequenceOrder: number;
  milestoneType: 'SIGNING' | 'GO_LIVE' | 'FINAL' | 'CUSTOM';
  percentage: string;
  subtotalAmount: string;
  actualTaxAmount: string;
  simulatedVatAmount: string;
  amount: string;
  dueDaysAfterGoLive: number | null;
  dueDate: string | null;
}

export interface TaxVerificationSummary {
  taxMode: TaxModeValue;
  confirmed: boolean;
  isTaxEnabled: boolean;
  isTaxRegistered: boolean;
  selectedTaxId: string | null;
  selectedTaxName: string | null;
  selectedTaxPercentage: number | null;
  availableTaxesCount: number;
  blockerReason: string | null;
}

export interface ProposedSimulatedBooksItemPayload {
  name: string;
  rate: number;
  product_type: 'service';
  item_type: 'sales';
  account_id: string;
  description: string;
}

export interface SalesOrderPayloadPreview {
  taxMode: TaxModeValue;
  customerId: string;
  referenceNumber: string;
  crmDealIdCustomFieldApiName: string | null;
  date: string | null;
  shipmentDate: string | null;
  lineItems: Array<{
    crmProductId: string | null;
    crmProductCode: string | null;
    booksItemId: string | null;
    itemName: string;
    quantity: number;
    rate: number;
    taxId: string | null;
    isSimulatedNonTaxLine: boolean;
  }>;
  financials: FinancialBreakdownSummary;
  milestoneSchedule: MilestonePreviewItem[];
  milestoneAllocationDisclaimer: string | null;
  simulatedChargeRepresentation: string | null;
  proposedSimulatedItemPayload: ProposedSimulatedBooksItemPayload | null;
  exactBooksSalesOrderPayload: CreateBooksSalesOrderPayload;
}

export interface SalesOrderSyncResult {
  outcome: SalesOrderSyncOutcome;
  creationOutcome: SalesOrderCreationState;
  taxMode: TaxModeValue;
  idempotencyKey?: string;
  reconciliationAttempts?: number;
  dryRun: boolean;
  correlationId: string;
  crmDealId: string;
  crmAccountId: string | null;
  dealId: string | null;
  salesOrderId: string | null;
  zohoSalesOrderId: string | null;
  zohoSalesOrderNumber: string | null;
  zohoContactId: string | null;
  booksItemId: string | null;
  financials: FinancialBreakdownSummary | null;
  milestones: MilestonePreviewItem[];
  milestoneAllocationDisclaimer: string | null;
  taxVerification: TaxVerificationSummary | null;
  plannedPayloadPreview?: SalesOrderPayloadPreview;
  blockerReason?: string;
  failureReason?: string;
}

export interface SalesOrderOutboxPayload extends Record<string, unknown> {
  outcome: 'IN_PROGRESS' | 'UNKNOWN' | 'COMPLETED' | 'BLOCKED' | 'FAILED';
  taxMode: TaxModeValue;
  crmDealId: string;
  crmAccountId: string | null;
  zohoContactId: string | null;
  organizationId: string;
  idempotencyKey: string;
  initialCorrelationId: string;
  lastCorrelationId: string;
  referenceNumber: string;
  zohoSalesOrderId?: string | null;
  zohoSalesOrderNumber?: string | null;
  expectedTotal?: string | null;
  postAttemptStartedAt?: string | null;
  reconciliationAttempts?: number;
  lastCheckedAt?: string | null;
}

export interface AcquireSalesOrderLeaseInput {
  idempotencyKey: string;
  crmDealId: string;
  taxMode: TaxModeValue;
  organizationId: string;
  correlationId: string;
  workerId: string;
  leaseDurationMs: number;
  maxAttempts: number;
  now: Date;
}

export interface AcquireSalesOrderLeaseResult {
  acquired: boolean;
  holderWorkerId: string | null;
  lockExpiresAt: Date | null;
  outbox: OutboxEvent;
  previousOutbox: OutboxEvent | null;
  existingDeal: Deal | null;
  existingSalesOrder: SalesOrder | null;
}

export interface UpdateSalesOrderOutboxInput {
  idempotencyKey: string;
  workerId: string;
  status: OutboxEventStatus;
  payload: SalesOrderOutboxPayload;
  attempts?: number;
  nextRetryAt?: Date | null;
  processedAt?: Date | null;
  lastError?: string | null;
  releaseLock?: boolean;
}

export interface SalesOrderRepository {
  findCustomerByCrmAccountId(crmCustomerId: string): Promise<Customer | null>;
  findProductMappingByKeys(keys: string[]): Promise<ProductMapping | null>;
  upsertExplicitProductMapping(data: {
    crmProductId: string;
    crmProductName: string;
    zohoItemId: string;
    zohoItemName: string;
    defaultUnitPrice: string;
    currency: string;
    isActive: boolean;
  }): Promise<ProductMapping>;
  findDealByCrmDealId(crmDealId: string): Promise<Deal | null>;
  findSalesOrderByIdempotencyKey(idempotencyKey: string): Promise<SalesOrder | null>;
  findOutboxByIdempotencyKey(idempotencyKey: string): Promise<OutboxEvent | null>;
  acquireSyncLease(input: AcquireSalesOrderLeaseInput): Promise<AcquireSalesOrderLeaseResult>;
  updateOutboxState(input: UpdateSalesOrderOutboxInput): Promise<OutboxEvent>;
  upsertDealAndProduct(data: {
    crmDealId: string;
    customerId: string;
    title: string;
    subtotalAmount: Prisma.Decimal;
    vatRate: Prisma.Decimal;
    vatAmount: Prisma.Decimal;
    simulatedVatAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    taxMode: TaxModeValue;
    currency: string;
    stage: string;
    goLiveDate: Date | null;
    closedWonAt: Date | null;
    integrationStatus: DealIntegrationStatus;
    lastError: string | null;
    lineItem: {
      productMappingId: string;
      crmLineItemId: string;
      crmProductId: string;
      productName: string;
      quantity: Prisma.Decimal;
      unitPrice: Prisma.Decimal;
      taxRate: Prisma.Decimal;
      lineSubtotal: Prisma.Decimal;
      lineTaxAmount: Prisma.Decimal;
      simulatedVatAmount: Prisma.Decimal;
      lineTotal: Prisma.Decimal;
      currency: string;
    };
  }): Promise<Deal>;
  upsertSalesOrder(data: {
    idempotencyKey: string;
    dealId: string;
    zohoSalesOrderId: string | null;
    zohoSalesOrderNumber: string | null;
    subtotalAmount: Prisma.Decimal;
    taxAmount: Prisma.Decimal;
    simulatedVatAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    taxMode: TaxModeValue;
    currency: string;
    status: SalesOrderStatus;
    lastError: string | null;
    syncedAt: Date | null;
  }): Promise<SalesOrder>;
  updateDealStatus(
    crmDealId: string,
    status: DealIntegrationStatus,
    lastError: string | null
  ): Promise<void>;
}

export function buildSalesOrderIdempotencyKey(
  organizationId: string,
  crmDealId: string
): string {
  return `books-salesorder:${organizationId}:${crmDealId}`;
}

export function parseSalesOrderOutboxPayload(
  raw: Prisma.JsonValue | null | undefined
): SalesOrderOutboxPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.idempotencyKey !== 'string' || typeof obj.crmDealId !== 'string') {
    return null;
  }
  return obj as SalesOrderOutboxPayload;
}

function toPrismaTaxMode(mode: TaxModeValue): TaxMode {
  return mode === 'DEMO_SIMULATED_VAT' ? TaxMode.DEMO_SIMULATED_VAT : TaxMode.NATIVE_UAE_VAT;
}

function salesOrderLinesMatchPlan(
  actualLines: BooksSalesOrderRecord['lineItems'],
  expectedLines: CreateBooksSalesOrderPayload['line_items']
): boolean {
  if (actualLines.length !== expectedLines.length) return false;

  const remaining = [...actualLines];
  for (const expected of expectedLines) {
    const expectedName = (expected.name ?? expected.description ?? '').trim().toLowerCase();
    const index = remaining.findIndex((actual) => {
      if (expected.item_id) return actual.itemId === expected.item_id;
      return (actual.name ?? '').trim().toLowerCase() === expectedName;
    });
    if (index < 0) return false;

    const [actual] = remaining.splice(index, 1);
    if (
      Math.abs(Number(actual.quantity) - Number(expected.quantity)) > 0.0001 ||
      Math.abs(Number(actual.rate) - Number(expected.rate)) > 0.01 ||
      (expected.tax_id
        ? actual.taxId !== expected.tax_id
        : Boolean(actual.taxId))
    ) {
      return false;
    }
  }
  return remaining.length === 0;
}

function mapBooksSalesOrderStatus(status: string | null | undefined): SalesOrderStatus {
  const normalized = (status ?? '').trim().toLowerCase();
  if (normalized === 'draft') return SalesOrderStatus.DRAFT;
  if (normalized === 'confirmed') return SalesOrderStatus.CONFIRMED;
  if (normalized === 'open') return SalesOrderStatus.OPEN;
  if (normalized === 'invoiced') return SalesOrderStatus.INVOICED;
  if (normalized === 'closed') return SalesOrderStatus.CLOSED;
  if (normalized === 'void') return SalesOrderStatus.VOID;
  return SalesOrderStatus.OPEN;
}

export const prismaSalesOrderRepository: SalesOrderRepository = {
  findCustomerByCrmAccountId(crmCustomerId) {
    return prisma.customer.findUnique({ where: { crmCustomerId } });
  },

  async findProductMappingByKeys(keys) {
    const clean = keys.filter((k) => k.trim() !== '');
    if (clean.length === 0) return null;
    const rows = await prisma.productMapping.findMany({
      where: { crmProductId: { in: clean } },
    });
    for (const key of clean) {
      const exact = rows.find((r) => r.crmProductId === key);
      if (exact) return exact;
    }
    return null;
  },

  upsertExplicitProductMapping(data) {
    return prisma.productMapping.upsert({
      where: { crmProductId: data.crmProductId },
      create: {
        crmProductId: data.crmProductId,
        crmProductName: data.crmProductName,
        zohoItemId: data.zohoItemId,
        zohoItemName: data.zohoItemName,
        defaultUnitPrice: new Prisma.Decimal(data.defaultUnitPrice),
        currency: data.currency,
        isActive: data.isActive,
      },
      update: {
        crmProductName: data.crmProductName,
        zohoItemId: data.zohoItemId,
        zohoItemName: data.zohoItemName,
        defaultUnitPrice: new Prisma.Decimal(data.defaultUnitPrice),
        currency: data.currency,
        isActive: data.isActive,
      },
    });
  },

  findDealByCrmDealId(crmDealId) {
    return prisma.deal.findUnique({ where: { crmDealId } });
  },

  findSalesOrderByIdempotencyKey(idempotencyKey) {
    return prisma.salesOrder.findUnique({ where: { idempotencyKey } });
  },

  findOutboxByIdempotencyKey(idempotencyKey) {
    return prisma.outboxEvent.findUnique({ where: { idempotencyKey } });
  },

  acquireSyncLease(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_salesorder_sync'::text), hashtext(${input.idempotencyKey}::text))`;

      const existingOutbox = await tx.outboxEvent.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
      });
      const existingDeal = await tx.deal.findUnique({
        where: { crmDealId: input.crmDealId },
      });
      const existingSalesOrder = await tx.salesOrder.findUnique({
        where: { idempotencyKey: input.idempotencyKey },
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
          existingDeal,
          existingSalesOrder,
        };
      }

      const previousPayload = parseSalesOrderOutboxPayload(existingOutbox?.payload);
      const initialCorrelationId =
        previousPayload?.initialCorrelationId ??
        existingOutbox?.correlationId ??
        input.correlationId;

      const preservedOutcome =
        previousPayload?.outcome === 'UNKNOWN'
          ? 'UNKNOWN'
          : previousPayload?.outcome === 'COMPLETED'
            ? 'COMPLETED'
            : 'IN_PROGRESS';

      const nextPayload: SalesOrderOutboxPayload = {
        ...(previousPayload ?? {}),
        outcome: preservedOutcome,
        taxMode: previousPayload?.taxMode ?? input.taxMode,
        crmDealId: input.crmDealId,
        crmAccountId: previousPayload?.crmAccountId ?? null,
        zohoContactId: previousPayload?.zohoContactId ?? null,
        organizationId: input.organizationId,
        idempotencyKey: input.idempotencyKey,
        initialCorrelationId,
        lastCorrelationId: input.correlationId,
        referenceNumber: input.crmDealId,
      };

      const lockExpiresAt = new Date(input.now.getTime() + input.leaseDurationMs);

      const outbox = await tx.outboxEvent.upsert({
        where: { idempotencyKey: input.idempotencyKey },
        create: {
          aggregateType: 'SalesOrder',
          aggregateId: input.crmDealId,
          eventType: 'ZOHO_BOOKS_SALESORDER_CREATE',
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
        existingDeal,
        existingSalesOrder,
      };
    });
  },

  updateOutboxState(input) {
    return prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('books_salesorder_sync'::text), hashtext(${input.idempotencyKey}::text))`;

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

  async upsertDealAndProduct(data) {
    const prismaTaxMode = toPrismaTaxMode(data.taxMode);
    return prisma.$transaction(async (tx) => {
      const deal = await tx.deal.upsert({
        where: { crmDealId: data.crmDealId },
        create: {
          crmDealId: data.crmDealId,
          customerId: data.customerId,
          title: data.title,
          dealValue: data.subtotalAmount,
          vatRate: data.vatRate,
          vatAmount: data.vatAmount,
          simulatedVatAmount: data.simulatedVatAmount,
          totalAmount: data.totalAmount,
          taxMode: prismaTaxMode,
          currency: data.currency,
          stage: data.stage,
          goLiveDate: data.goLiveDate,
          closedWonAt: data.closedWonAt,
          integrationStatus: data.integrationStatus,
          idempotencyKey: `deal:${data.crmDealId}`,
          lastError: data.lastError,
        },
        update: {
          customerId: data.customerId,
          title: data.title,
          dealValue: data.subtotalAmount,
          vatRate: data.vatRate,
          vatAmount: data.vatAmount,
          simulatedVatAmount: data.simulatedVatAmount,
          totalAmount: data.totalAmount,
          taxMode: prismaTaxMode,
          currency: data.currency,
          stage: data.stage,
          goLiveDate: data.goLiveDate,
          closedWonAt: data.closedWonAt,
          integrationStatus: data.integrationStatus,
          lastError: data.lastError,
        },
      });

      await tx.dealProduct.upsert({
        where: {
          dealId_crmLineItemId: {
            dealId: deal.id,
            crmLineItemId: data.lineItem.crmLineItemId,
          },
        },
        create: {
          dealId: deal.id,
          productMappingId: data.lineItem.productMappingId,
          crmLineItemId: data.lineItem.crmLineItemId,
          crmProductId: data.lineItem.crmProductId,
          productName: data.lineItem.productName,
          quantity: data.lineItem.quantity,
          unitPrice: data.lineItem.unitPrice,
          taxRate: data.lineItem.taxRate,
          lineSubtotal: data.lineItem.lineSubtotal,
          lineTaxAmount: data.lineItem.lineTaxAmount,
          simulatedVatAmount: data.lineItem.simulatedVatAmount,
          lineTotal: data.lineItem.lineTotal,
          currency: data.lineItem.currency,
        },
        update: {
          productMappingId: data.lineItem.productMappingId,
          crmProductId: data.lineItem.crmProductId,
          productName: data.lineItem.productName,
          quantity: data.lineItem.quantity,
          unitPrice: data.lineItem.unitPrice,
          taxRate: data.lineItem.taxRate,
          lineSubtotal: data.lineItem.lineSubtotal,
          lineTaxAmount: data.lineItem.lineTaxAmount,
          simulatedVatAmount: data.lineItem.simulatedVatAmount,
          lineTotal: data.lineItem.lineTotal,
          currency: data.lineItem.currency,
        },
      });

      return deal;
    });
  },

  upsertSalesOrder(data) {
    const prismaTaxMode = toPrismaTaxMode(data.taxMode);
    return prisma.salesOrder.upsert({
      where: { idempotencyKey: data.idempotencyKey },
      create: {
        dealId: data.dealId,
        zohoSalesOrderId: data.zohoSalesOrderId,
        zohoSalesOrderNumber: data.zohoSalesOrderNumber,
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        totalAmount: data.totalAmount,
        taxMode: prismaTaxMode,
        currency: data.currency,
        status: data.status,
        idempotencyKey: data.idempotencyKey,
        lastError: data.lastError,
        syncedAt: data.syncedAt,
      },
      update: {
        ...(data.zohoSalesOrderId !== undefined ? { zohoSalesOrderId: data.zohoSalesOrderId } : {}),
        ...(data.zohoSalesOrderNumber !== undefined
          ? { zohoSalesOrderNumber: data.zohoSalesOrderNumber }
          : {}),
        subtotalAmount: data.subtotalAmount,
        taxAmount: data.taxAmount,
        simulatedVatAmount: data.simulatedVatAmount,
        totalAmount: data.totalAmount,
        taxMode: prismaTaxMode,
        currency: data.currency,
        status: data.status,
        lastError: data.lastError,
        syncedAt: data.syncedAt,
      },
    });
  },

  async updateDealStatus(crmDealId, status, lastError) {
    await prisma.deal.updateMany({
      where: { crmDealId },
      data: { integrationStatus: status, lastError },
    });
  },
};

export interface SalesOrderSyncClients {
  crm: Pick<ReturnType<typeof createCrmClient>, 'getRecordById' | 'getDealRelatedProducts'>;
  books: Pick<
    ReturnType<typeof createBooksClient>,
    | 'getOrganizationId'
    | 'getItemById'
    | 'listItemsForDiscovery'
    | 'getTaxConfiguration'
    | 'getSalesOrderFields'
    | 'listSalesOrders'
    | 'getSalesOrderById'
    | 'createSalesOrder'
  >;
  repository: SalesOrderRepository;
  defaultTaxMode?: TaxModeValue;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  workerId?: string;
  leaseDurationMs?: number;
  lockWaitMaxAttempts?: number;
  lockWaitDelayMs?: number;
  reconciliationMaxAttempts?: number;
  reconciliationDelaysMs?: number[];
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : null;
}

function extractLookupId(val: unknown): string | null {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
  const obj = val as Record<string, unknown>;
  return obj.id ? String(obj.id) : null;
}

function parseIsoDateOrNull(val: unknown): Date | null {
  const s = asNonEmptyString(val);
  if (!s) return null;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toYyyyMmDd(val: unknown): string | null {
  const s = asNonEmptyString(val);
  if (!s) return null;
  const match = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

function isDefinitiveClientRejection(error: unknown): boolean {
  if (!(error instanceof ZohoApiRequestError)) return false;
  if (error.isTimeout || error.isUncertainOutcome || error.httpStatus === null) return false;
  return (
    error.httpStatus >= 400 &&
    error.httpStatus < 500 &&
    error.httpStatus !== 408 &&
    error.httpStatus !== 429
  );
}

/**
 * Verifies the live Zoho Books UAE 5% VAT tax configuration.
 * Never invents or guesses a tax ID.
 */
export function verifyBooksVatConfiguration(
  taxConfig: BooksTaxConfigSummary,
  expectedVatRateInput = '5.00'
): { tax: BooksTaxRecord | null; summary: TaxVerificationSummary } {
  const expectedRate = toDecimal(expectedVatRateInput);
  const activeMatchingTaxes = taxConfig.taxes.filter((t) => {
    if (!t.isActive || !t.taxId) return false;
    try {
      return toDecimal(String(t.taxPercentage)).equals(expectedRate);
    } catch {
      return false;
    }
  });

  if (!taxConfig.isTaxEnabled) {
    return {
      tax: null,
      summary: {
        taxMode: 'NATIVE_UAE_VAT',
        confirmed: false,
        isTaxEnabled: false,
        isTaxRegistered: taxConfig.isTaxRegistered,
        selectedTaxId: null,
        selectedTaxName: null,
        selectedTaxPercentage: null,
        availableTaxesCount: taxConfig.taxes.length,
        blockerReason: `Zoho Books organization ${taxConfig.organizationId} has tax disabled (is_tax_enabled=false, is_tax_registered=${String(taxConfig.isTaxRegistered)}, active taxes=${taxConfig.taxes.length}). Configure and enable 5% UAE VAT in Zoho Books Settings before creating Sales Orders under NATIVE_UAE_VAT.`,
      },
    };
  }

  if (activeMatchingTaxes.length === 0) {
    return {
      tax: null,
      summary: {
        taxMode: 'NATIVE_UAE_VAT',
        confirmed: false,
        isTaxEnabled: taxConfig.isTaxEnabled,
        isTaxRegistered: taxConfig.isTaxRegistered,
        selectedTaxId: null,
        selectedTaxName: null,
        selectedTaxPercentage: null,
        availableTaxesCount: taxConfig.taxes.length,
        blockerReason: `No active ${expectedRate.toFixed(2)}% VAT tax was found in Zoho Books organization ${taxConfig.organizationId} (available taxes=${taxConfig.taxes.length}).`,
      },
    };
  }

  let selected: BooksTaxRecord | null = null;
  if (activeMatchingTaxes.length === 1) {
    selected = activeMatchingTaxes[0];
  } else {
    const vatNamed = activeMatchingTaxes.filter((t) =>
      /standard|vat/i.test(t.taxName)
    );
    if (vatNamed.length === 1) {
      selected = vatNamed[0];
    } else {
      return {
        tax: null,
        summary: {
          taxMode: 'NATIVE_UAE_VAT',
          confirmed: false,
          isTaxEnabled: taxConfig.isTaxEnabled,
          isTaxRegistered: taxConfig.isTaxRegistered,
          selectedTaxId: null,
          selectedTaxName: null,
          selectedTaxPercentage: null,
          availableTaxesCount: taxConfig.taxes.length,
          blockerReason: `Multiple ambiguous active ${expectedRate.toFixed(2)}% taxes exist in Zoho Books (${activeMatchingTaxes.map((t) => `${t.taxName}:${t.taxId}`).join(', ')}).`,
        },
      };
    }
  }

  return {
    tax: selected,
    summary: {
      taxMode: 'NATIVE_UAE_VAT',
      confirmed: true,
      isTaxEnabled: taxConfig.isTaxEnabled,
      isTaxRegistered: taxConfig.isTaxRegistered,
      selectedTaxId: selected.taxId,
      selectedTaxName: selected.taxName,
      selectedTaxPercentage: selected.taxPercentage,
      availableTaxesCount: taxConfig.taxes.length,
      blockerReason: null,
    },
  };
}

function findDealIdCustomField(fields: BooksSalesOrderCustomFieldMeta[]): string | null {
  const match = fields.find(
    (f) =>
      f.isCustomField &&
      f.isActive &&
      /crm[_\s-]*deal[_\s-]*id/i.test(`${f.apiName} ${f.label}`)
  );
  return match?.apiName ?? null;
}

export function createSalesOrderSyncService(
  deps: Partial<SalesOrderSyncClients> = {}
) {
  const crm = deps.crm ?? createCrmClient();
  const books = deps.books ?? createBooksClient();
  const repository = deps.repository ?? prismaSalesOrderRepository;
  const defaultTaxMode: TaxModeValue = deps.defaultTaxMode ?? env.DEMO_TAX_MODE;
  const now = deps.now ?? (() => new Date());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const workerId = deps.workerId ?? `so-worker-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const leaseDurationMs = deps.leaseDurationMs ?? DEFAULT_LEASE_DURATION_MS;
  const lockWaitMaxAttempts = Math.max(1, deps.lockWaitMaxAttempts ?? DEFAULT_LOCK_WAIT_MAX_ATTEMPTS);
  const lockWaitDelayMs = Math.max(0, deps.lockWaitDelayMs ?? DEFAULT_LOCK_WAIT_DELAY_MS);
  const reconciliationMaxAttempts = Math.max(
    1,
    deps.reconciliationMaxAttempts ?? DEFAULT_RECONCILIATION_MAX_ATTEMPTS
  );
  const reconciliationDelaysMs =
    deps.reconciliationDelaysMs ?? DEFAULT_RECONCILIATION_DELAYS_MS;

  async function ensureExplicitDemoMapping(): Promise<ProductMapping> {
    return repository.upsertExplicitProductMapping({
      crmProductId: EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductCode,
      crmProductName: EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductName,
      zohoItemId: EXPLICIT_DEMO_PRODUCT_MAPPING.zohoItemId,
      zohoItemName: EXPLICIT_DEMO_PRODUCT_MAPPING.zohoItemName,
      defaultUnitPrice: EXPLICIT_DEMO_PRODUCT_MAPPING.defaultUnitPrice,
      currency: EXPLICIT_DEMO_PRODUCT_MAPPING.currency,
      isActive: true,
    });
  }

  async function reconcileSalesOrderByReference(params: {
    crmDealId: string;
    zohoContactId: string;
    correlationId: string;
    maxAttempts?: number;
  }): Promise<{
    matches: BooksSalesOrderRecord[];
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
        const res = await books.listSalesOrders(
          {
            referenceNumber: params.crmDealId,
            customerId: params.zohoContactId,
            perPage: 50,
          },
          { correlationId: params.correlationId }
        );
        const exact = res.data.filter(
          (so) =>
            so.customerId === params.zohoContactId &&
            (so.referenceNumber === params.crmDealId ||
              so.customFields.some((cf) => String(cf.value ?? '') === params.crmDealId))
        );
        if (exact.length > 0) {
          return { matches: exact, attemptsUsed: attempt + 1, lastSearchError: null };
        }
        lastSearchError = null;
      } catch (err) {
        lastSearchError =
          redactErrorMessage(err instanceof Error ? err : 'Books Sales Order reconciliation failed') ??
          'Books Sales Order reconciliation failed';
      }
    }

    return {
      matches: [],
      attemptsUsed: maxAttempts,
      lastSearchError,
    };
  }

  async function inspectPreconditionsAndBuildPlan(params: {
    input: SalesOrderSyncInput;
    taxMode: TaxModeValue;
    correlationId: string;
    organizationId: string;
    idempotencyKey: string;
    dryRun: boolean;
  }): Promise<
    | {
        ok: true;
        crmDeal: CrmRecord;
        crmProduct: CrmRecord;
        customer: Customer;
        mapping: ProductMapping;
        booksItem: BooksItemDetailRecord;
        taxVerification: TaxVerificationSummary;
        selectedTax: BooksTaxRecord | null;
        financials: FinancialBreakdownSummary;
        milestones: MilestonePreviewItem[];
        milestoneAllocationDisclaimer: string | null;
        subtotalDecimal: Prisma.Decimal;
        vatRateDecimal: Prisma.Decimal;
        vatAmountDecimal: Prisma.Decimal;
        simulatedVatAmountDecimal: Prisma.Decimal;
        totalDecimal: Prisma.Decimal;
        unitPriceDecimal: Prisma.Decimal;
        quantityDecimal: Prisma.Decimal;
        crmDealIdCustomFieldApiName: string | null;
        payload: CreateBooksSalesOrderPayload;
        preview: SalesOrderPayloadPreview;
      }
    | { ok: false; result: SalesOrderSyncResult }
  > {
    if (params.input.ensureDemoMapping !== false && !params.dryRun) {
      await ensureExplicitDemoMapping();
    }

    const [dealRes, dealProductsRes] = await Promise.all([
      crm.getRecordById('Deals', params.input.crmDealId, {
        correlationId: params.correlationId,
      }),
      crm.getDealRelatedProducts(
        params.input.crmDealId,
        ['id', 'Product_Name', 'Product_Code', 'Unit_Price', 'Product_Active'],
        { correlationId: params.correlationId }
      ),
    ]);

    const crmDeal = dealRes.data;
    if (!crmDeal) {
      throw new AppError(
        `CRM Deal ${params.input.crmDealId} was not found`,
        404,
        'CRM_DEAL_NOT_FOUND'
      );
    }

    const stage = asNonEmptyString(crmDeal.Stage) ?? '';
    const crmAccountId = extractLookupId(crmDeal.Account_Name);
    const dealName = asNonEmptyString(crmDeal.Deal_Name) ?? `Deal ${params.input.crmDealId}`;
    const dealAmountRaw = crmDeal.Amount;
    if (dealAmountRaw === null || dealAmountRaw === undefined) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: null,
          booksItemId: null,
          financials: null,
          milestones: [],
          milestoneAllocationDisclaimer: null,
          taxVerification: null,
          blockerReason: `CRM Deal ${params.input.crmDealId} has no Amount.`,
        },
      };
    }

    const subtotalInputDecimal = roundCurrency(toDecimal(String(dealAmountRaw)));
    const goLiveDate = parseIsoDateOrNull(crmDeal.Go_live_date) ?? undefined;
    const schedule = calculateMilestoneSchedule({
      subtotalAmount: subtotalInputDecimal,
      vatRate: params.input.vatRate ?? '5.00',
      taxMode: params.taxMode,
      goLiveDate,
      milestones: [
        { milestoneType: 'SIGNING', label: 'Contract Signing (50%)', percentage: '50' },
        {
          milestoneType: 'GO_LIVE',
          label: 'Go-live (30%)',
          percentage: '30',
          dueDaysAfterGoLive: 0,
        },
        {
          milestoneType: 'FINAL',
          label: '90 Days After Go-live (20%)',
          percentage: '20',
          dueDaysAfterGoLive: 90,
        },
      ],
    });
    const totals = schedule.contract;
    const currency = asNonEmptyString(crmDeal.Currency) ?? 'AED';
    const financials: FinancialBreakdownSummary = {
      taxMode: params.taxMode,
      subtotalAmount: totals.subtotalAmount.toFixed(2),
      vatRate: totals.vatRate.toFixed(2),
      vatAmount: totals.vatAmount.toFixed(2),
      simulatedVatRate: totals.simulatedVatRate.toFixed(2),
      simulatedVatAmount: totals.simulatedVatAmount.toFixed(2),
      totalAmount: totals.totalAmount.toFixed(2),
      currency,
    };

    const milestonesPreview: MilestonePreviewItem[] = schedule.milestones.map((m) => ({
      sequenceOrder: m.sequenceOrder,
      milestoneType: m.milestoneType,
      percentage: m.percentage.toFixed(2),
      subtotalAmount: m.subtotalAmount.toFixed(2),
      actualTaxAmount: m.taxAmount.toFixed(2),
      simulatedVatAmount: m.simulatedVatAmount.toFixed(2),
      amount: m.amount.toFixed(2),
      dueDaysAfterGoLive: m.dueDaysAfterGoLive,
      dueDate: m.dueDate ? m.dueDate.toISOString().slice(0, 10) : null,
    }));

    if (stage !== 'Closed Won') {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: null,
          booksItemId: null,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: `CRM Deal ${params.input.crmDealId} stage is "${stage}", expected "Closed Won".`,
        },
      };
    }

    if (!crmAccountId) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId: null,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: null,
          booksItemId: null,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: `CRM Deal ${params.input.crmDealId} has no linked Account.`,
        },
      };
    }

    const customer = await repository.findCustomerByCrmAccountId(crmAccountId);
    if (
      !customer?.zohoContactId ||
      (customer.matchingStatus !== CustomerMatchStatus.MATCHED &&
        customer.matchingStatus !== CustomerMatchStatus.MANUALLY_RESOLVED)
    ) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: customer?.zohoContactId ?? null,
          booksItemId: null,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: `CRM Account ${crmAccountId} is not yet synced to an active Zoho Books customer in PostgreSQL.`,
        },
      };
    }

    if (dealProductsRes.data.length === 0) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRODUCT_MAPPING',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: customer.zohoContactId,
          booksItemId: null,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: `CRM Deal ${params.input.crmDealId} has 0 related CRM Products; explicit ProductMapping cannot be bypassed.`,
        },
      };
    }

    const crmProduct = dealProductsRes.data[0];
    const crmProductCode = asNonEmptyString(crmProduct.Product_Code);
    const crmProductId = String(crmProduct.id);
    const lookupKeys = [crmProductCode ?? '', crmProductId].filter(Boolean);

    let mapping = await repository.findProductMappingByKeys(lookupKeys);
    if (
      !mapping &&
      params.dryRun &&
      params.input.ensureDemoMapping !== false &&
      crmProductCode === EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductCode
    ) {
      mapping = {
        id: 'dry-run-explicit-demo-mapping',
        crmProductId: EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductCode,
        crmProductName: EXPLICIT_DEMO_PRODUCT_MAPPING.crmProductName,
        zohoItemId: EXPLICIT_DEMO_PRODUCT_MAPPING.zohoItemId,
        zohoItemName: EXPLICIT_DEMO_PRODUCT_MAPPING.zohoItemName,
        defaultUnitPrice: new Prisma.Decimal(EXPLICIT_DEMO_PRODUCT_MAPPING.defaultUnitPrice),
        currency: EXPLICIT_DEMO_PRODUCT_MAPPING.currency,
        isActive: true,
        createdAt: now(),
        updatedAt: now(),
      };
    }

    if (!mapping || !mapping.isActive) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRODUCT_MAPPING',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: customer.zohoContactId,
          booksItemId: mapping?.zohoItemId ?? null,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: !mapping
            ? `No explicit ProductMapping found for CRM Product Code "${crmProductCode ?? 'none'}" / ID "${crmProductId}".`
            : `ProductMapping for "${mapping.crmProductId}" → Books Item "${mapping.zohoItemId}" is inactive.`,
        },
      };
    }

    const [booksItemRes, taxConfigRes, soFieldsRes, itemsListRes] = await Promise.all([
      books.getItemById(mapping.zohoItemId, { correlationId: params.correlationId }).catch(() => null),
      books.getTaxConfiguration({ correlationId: params.correlationId }),
      books
        .getSalesOrderFields({ correlationId: params.correlationId })
        .catch(() => ({ data: [] as BooksSalesOrderCustomFieldMeta[] })),
      params.taxMode === 'DEMO_SIMULATED_VAT'
        ? books
            .listItemsForDiscovery({ perPage: 200, correlationId: params.correlationId })
            .catch(() => ({ data: [] }))
        : Promise.resolve({ data: [] }),
    ]);

    const booksItem = booksItemRes?.data ?? null;
    if (!booksItem || (booksItem.status ?? '').toLowerCase() !== 'active') {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRODUCT_MAPPING',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: customer.zohoContactId,
          booksItemId: mapping.zohoItemId,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: !booksItem
            ? `Mapped Books Item ${mapping.zohoItemId} was not found in Zoho Books.`
            : `Mapped Books Item ${mapping.zohoItemId} is not active (status="${booksItem.status ?? 'unknown'}").`,
        },
      };
    }

    const crmDealIdCustomFieldApiName = findDealIdCustomField(soFieldsRes.data);
    const unitPriceRaw = crmProduct.Unit_Price ?? booksItem.rate ?? totals.subtotalAmount.toFixed(2);
    const unitPriceDecimal = roundCurrency(toDecimal(String(unitPriceRaw)));
    const quantityDecimal = new Prisma.Decimal('1');

    if (booksItem.rate !== null && booksItem.rate !== undefined) {
      const booksItemRateDecimal = roundCurrency(toDecimal(String(booksItem.rate)));
      if (!booksItemRateDecimal.equals(totals.subtotalAmount)) {
        return {
          ok: false,
          result: {
            outcome: 'BLOCKED_PRODUCT_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: params.taxMode,
            idempotencyKey: params.idempotencyKey,
            dryRun: params.dryRun,
            correlationId: params.correlationId,
            crmDealId: params.input.crmDealId,
            crmAccountId,
            dealId: null,
            salesOrderId: null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: customer.zohoContactId,
            booksItemId: booksItem.itemId,
            financials,
            milestones: milestonesPreview,
            milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
            taxVerification: null,
            blockerReason: `Mapped Zoho Books Item ${booksItem.itemId} rate (${booksItemRateDecimal.toFixed(2)}) does not match CRM Deal subtotal (${totals.subtotalAmount.toFixed(2)}).`,
          },
        };
      }
    }

    if (!roundCurrency(unitPriceDecimal.mul(quantityDecimal)).equals(totals.subtotalAmount)) {
      return {
        ok: false,
        result: {
          outcome: 'BLOCKED_PRECONDITION',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode: params.taxMode,
          idempotencyKey: params.idempotencyKey,
          dryRun: params.dryRun,
          correlationId: params.correlationId,
          crmDealId: params.input.crmDealId,
          crmAccountId,
          dealId: null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: customer.zohoContactId,
          booksItemId: booksItem.itemId,
          financials,
          milestones: milestonesPreview,
          milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
          taxVerification: null,
          blockerReason: `CRM Deal subtotal (${totals.subtotalAmount.toFixed(2)}) does not match product line subtotal (${unitPriceDecimal.toFixed(2)}).`,
        },
      };
    }

    const orderDate = toYyyyMmDd(crmDeal.Closing_Date);
    const shipmentDate = toYyyyMmDd(crmDeal.Go_live_date);

    // Branch cleanly and explicitly by tax mode — NEVER silent-switch modes!
    if (params.taxMode === 'NATIVE_UAE_VAT') {
      const vatCheck = verifyBooksVatConfiguration(
        taxConfigRes.data,
        params.input.vatRate ?? '5.00'
      );
      if (!vatCheck.summary.confirmed || !vatCheck.tax) {
        return {
          ok: false,
          result: {
            outcome: 'BLOCKED_TAX_CONFIG',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode: params.taxMode,
            idempotencyKey: params.idempotencyKey,
            dryRun: params.dryRun,
            correlationId: params.correlationId,
            crmDealId: params.input.crmDealId,
            crmAccountId,
            dealId: null,
            salesOrderId: null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: customer.zohoContactId,
            booksItemId: booksItem.itemId,
            financials,
            milestones: milestonesPreview,
            milestoneAllocationDisclaimer: schedule.allocationDisclaimer,
            taxVerification: vatCheck.summary,
            blockerReason:
              vatCheck.summary.blockerReason ?? 'VAT configuration could not be verified.',
          },
        };
      }

      const payload: CreateBooksSalesOrderPayload = {
        customer_id: customer.zohoContactId,
        reference_number: params.input.crmDealId,
        ...(orderDate ? { date: orderDate } : {}),
        ...(shipmentDate ? { shipment_date: shipmentDate } : {}),
        notes: `Synced from Zoho CRM Deal ${params.input.crmDealId} (${dealName})`,
        line_items: [
          {
            item_id: booksItem.itemId,
            name: booksItem.name,
            rate: Number(unitPriceDecimal.toFixed(2)),
            quantity: 1,
            tax_id: vatCheck.tax.taxId,
          },
        ],
        ...(crmDealIdCustomFieldApiName
          ? { custom_fields: [{ api_name: crmDealIdCustomFieldApiName, value: params.input.crmDealId }] }
          : {}),
      };

      const preview: SalesOrderPayloadPreview = {
        taxMode: 'NATIVE_UAE_VAT',
        customerId: customer.zohoContactId,
        referenceNumber: params.input.crmDealId,
        crmDealIdCustomFieldApiName,
        date: orderDate,
        shipmentDate,
        lineItems: [
          {
            crmProductId,
            crmProductCode,
            booksItemId: booksItem.itemId,
            itemName: booksItem.name,
            quantity: 1,
            rate: Number(unitPriceDecimal.toFixed(2)),
            taxId: vatCheck.tax.taxId,
            isSimulatedNonTaxLine: false,
          },
        ],
        financials,
        milestoneSchedule: milestonesPreview,
        milestoneAllocationDisclaimer: null,
        simulatedChargeRepresentation: null,
        proposedSimulatedItemPayload: null,
        exactBooksSalesOrderPayload: payload,
      };

      return {
        ok: true,
        crmDeal,
        crmProduct,
        customer,
        mapping,
        booksItem,
        taxVerification: vatCheck.summary,
        selectedTax: vatCheck.tax,
        financials,
        milestones: milestonesPreview,
        milestoneAllocationDisclaimer: null,
        subtotalDecimal: totals.subtotalAmount,
        vatRateDecimal: totals.vatRate,
        vatAmountDecimal: totals.vatAmount,
        simulatedVatAmountDecimal: totals.simulatedVatAmount,
        totalDecimal: totals.totalAmount,
        unitPriceDecimal,
        quantityDecimal,
        crmDealIdCustomFieldApiName,
        payload,
        preview,
      };
    }

    // DEMO_SIMULATED_VAT mode: NEVER assign tax_id or item_id on the simulation line, NEVER fabricate TRN
    const simulatedAmountNumber = Number(totals.simulatedVatAmount.toFixed(2));
    const proposedSimulatedItemPayload: ProposedSimulatedBooksItemPayload | null = null;

    const payload: CreateBooksSalesOrderPayload = {
      customer_id: customer.zohoContactId,
      reference_number: params.input.crmDealId,
      ...(orderDate ? { date: orderDate } : {}),
      ...(shipmentDate ? { shipment_date: shipmentDate } : {}),
      notes: DEMO_SIMULATION_DISCLAIMER,
      terms:
        'Demo billing simulation only (50% Signing AED 63,000 / 30% Go-live AED 37,800 / 20% 90d post go-live AED 25,200). This is not statutory UAE VAT and not a UAE Tax Invoice.',
      line_items: [
        {
          item_id: booksItem.itemId,
          name: booksItem.name,
          description: `Contract implementation scope from CRM Deal ${params.input.crmDealId} (${dealName})`,
          rate: Number(unitPriceDecimal.toFixed(2)),
          quantity: 1,
        },
        {
          name: SIMULATED_VAT_ITEM_NAME,
          description:
            'Demo-only 5% billing simulation (AED 6,000.00). This is not statutory UAE VAT and not a UAE Tax Invoice; no Zoho item_id, tax_id, or TRN applied.',
          product_type: 'service',
          rate: simulatedAmountNumber,
          quantity: 1,
        },
      ],
      ...(crmDealIdCustomFieldApiName
        ? { custom_fields: [{ api_name: crmDealIdCustomFieldApiName, value: params.input.crmDealId }] }
        : {}),
    };

    const taxVerification: TaxVerificationSummary = {
      taxMode: 'DEMO_SIMULATED_VAT',
      confirmed: true,
      isTaxEnabled: taxConfigRes.data.isTaxEnabled,
      isTaxRegistered: taxConfigRes.data.isTaxRegistered,
      selectedTaxId: null,
      selectedTaxName: null,
      selectedTaxPercentage: null,
      availableTaxesCount: taxConfigRes.data.taxes.length,
      blockerReason: null,
    };

    const representationSummary = `Non-tax Sales Order service line item "${SIMULATED_VAT_ITEM_NAME}" (product_type="service", no item_id, no tax_id)`;

    const preview: SalesOrderPayloadPreview = {
      taxMode: 'DEMO_SIMULATED_VAT',
      customerId: customer.zohoContactId,
      referenceNumber: params.input.crmDealId,
      crmDealIdCustomFieldApiName,
      date: orderDate,
      shipmentDate,
      lineItems: [
        {
          crmProductId,
          crmProductCode,
          booksItemId: booksItem.itemId,
          itemName: booksItem.name,
          quantity: 1,
          rate: Number(unitPriceDecimal.toFixed(2)),
          taxId: null,
          isSimulatedNonTaxLine: false,
        },
        {
          crmProductId: null,
          crmProductCode: null,
          booksItemId: null,
          itemName: SIMULATED_VAT_ITEM_NAME,
          quantity: 1,
          rate: simulatedAmountNumber,
          taxId: null,
          isSimulatedNonTaxLine: true,
        },
      ],
      financials,
      milestoneSchedule: milestonesPreview,
      milestoneAllocationDisclaimer: DEMO_BILLING_ALLOCATION_DISCLAIMER,
      simulatedChargeRepresentation: representationSummary,
      proposedSimulatedItemPayload,
      exactBooksSalesOrderPayload: payload,
    };

    return {
      ok: true,
      crmDeal,
      crmProduct,
      customer,
      mapping,
      booksItem,
      taxVerification,
      selectedTax: null,
      financials,
      milestones: milestonesPreview,
      milestoneAllocationDisclaimer: DEMO_BILLING_ALLOCATION_DISCLAIMER,
      subtotalDecimal: totals.subtotalAmount,
      vatRateDecimal: totals.vatRate,
      vatAmountDecimal: totals.vatAmount,
      simulatedVatAmountDecimal: totals.simulatedVatAmount,
      totalDecimal: totals.totalAmount,
      unitPriceDecimal,
      quantityDecimal,
      crmDealIdCustomFieldApiName,
      payload,
      preview,
    };
  }

  async function acquireLeaseWithBoundedWait(params: {
    input: SalesOrderSyncInput;
    taxMode: TaxModeValue;
    leaseOwnerId: string;
    correlationId: string;
    organizationId: string;
    idempotencyKey: string;
  }): Promise<AcquireSalesOrderLeaseResult> {
    let lastAttempt: AcquireSalesOrderLeaseResult | null = null;

    for (let attempt = 0; attempt < lockWaitMaxAttempts; attempt += 1) {
      const result = await repository.acquireSyncLease({
        idempotencyKey: params.idempotencyKey,
        crmDealId: params.input.crmDealId,
        taxMode: params.taxMode,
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
      if (attempt + 1 < lockWaitMaxAttempts) {
        await sleep(lockWaitDelayMs);
      }
    }

    throw new AppError(
      `Sales Order sync for CRM Deal ${params.input.crmDealId} is currently locked by worker ${lastAttempt?.holderWorkerId ?? 'unknown'}`,
      409,
      'SALES_ORDER_SYNC_LOCKED'
    );
  }

  return {
    async syncSalesOrder(input: SalesOrderSyncInput): Promise<SalesOrderSyncResult> {
      return runWithZohoLogContext({ crmDealId: input.crmDealId }, async () => {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const dryRun = Boolean(input.dryRun);
      const taxMode: TaxModeValue = input.taxMode ?? defaultTaxMode;
      const organizationId = await books.getOrganizationId(correlationId);
      const idempotencyKey = buildSalesOrderIdempotencyKey(organizationId, input.crmDealId);

      // Dry-run path: zero DB writes, zero Books writes
      if (dryRun) {
        const existingSo = await repository.findSalesOrderByIdempotencyKey(idempotencyKey);
        const existingDeal = await repository.findDealByCrmDealId(input.crmDealId);
        const existingOutbox = await repository.findOutboxByIdempotencyKey(idempotencyKey);
        const existingOutboxPayload = parseSalesOrderOutboxPayload(existingOutbox?.payload);

        const recordedMode =
          existingSo?.taxMode ?? existingDeal?.taxMode ?? existingOutboxPayload?.taxMode ?? null;
        if (recordedMode && recordedMode !== taxMode) {
          return {
            outcome: 'BLOCKED_TAX_MODE_MISMATCH',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode,
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: existingOutboxPayload?.crmAccountId ?? null,
            dealId: existingDeal?.id ?? null,
            salesOrderId: existingSo?.id ?? null,
            zohoSalesOrderId: existingSo?.zohoSalesOrderId ?? null,
            zohoSalesOrderNumber: existingSo?.zohoSalesOrderNumber ?? null,
            zohoContactId: existingOutboxPayload?.zohoContactId ?? null,
            booksItemId: null,
            financials: null,
            milestones: [],
            milestoneAllocationDisclaimer: null,
            taxVerification: null,
            blockerReason: `Existing Sales Order / Deal record uses taxMode=${recordedMode}, refusing to mix with requested taxMode=${taxMode}.`,
          };
        }

        if (existingSo?.zohoSalesOrderId) {
          const remoteCheck = await books
            .getSalesOrderById(existingSo.zohoSalesOrderId, { correlationId })
            .catch(() => null);
          if (remoteCheck?.data) {
            return {
              outcome: 'EXISTING_MAPPING',
              creationOutcome: 'NOT_ATTEMPTED',
              taxMode,
              idempotencyKey,
              dryRun: true,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: null,
              dealId: existingDeal?.id ?? existingSo.dealId,
              salesOrderId: existingSo.id,
              zohoSalesOrderId: existingSo.zohoSalesOrderId,
              zohoSalesOrderNumber:
                remoteCheck.data.salesOrderNumber ?? existingSo.zohoSalesOrderNumber,
              zohoContactId: remoteCheck.data.customerId,
              booksItemId: remoteCheck.data.lineItems[0]?.itemId ?? null,
              financials: {
                taxMode,
                subtotalAmount: existingSo.subtotalAmount.toFixed(2),
                vatRate:
                  taxMode === 'NATIVE_UAE_VAT'
                    ? (existingDeal?.vatRate.toFixed(2) ?? '5.00')
                    : '0.00',
                vatAmount: existingSo.taxAmount.toFixed(2),
                simulatedVatRate: taxMode === 'DEMO_SIMULATED_VAT' ? '5.00' : '0.00',
                simulatedVatAmount: existingSo.simulatedVatAmount.toFixed(2),
                totalAmount: existingSo.totalAmount.toFixed(2),
                currency: existingSo.currency,
              },
              milestones: [],
              milestoneAllocationDisclaimer:
                taxMode === 'DEMO_SIMULATED_VAT' ? DEMO_BILLING_ALLOCATION_DISCLAIMER : null,
              taxVerification: null,
            };
          }
        }

        if (existingOutboxPayload?.outcome === 'UNKNOWN') {
          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            taxMode,
            idempotencyKey,
            dryRun: true,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: existingOutboxPayload.crmAccountId ?? null,
            dealId: existingDeal?.id ?? null,
            salesOrderId: existingSo?.id ?? null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: existingOutboxPayload.zohoContactId ?? null,
            booksItemId: null,
            financials: null,
            milestones: [],
            milestoneAllocationDisclaimer: null,
            taxVerification: null,
            blockerReason:
              existingOutbox?.lastError ??
              'Earlier Sales Order creation outcome is UNKNOWN and pending reconciliation.',
          };
        }

        const plan = await inspectPreconditionsAndBuildPlan({
          input,
          taxMode,
          correlationId,
          organizationId,
          idempotencyKey,
          dryRun: true,
        });

        if (!plan.ok) {
          return plan.result;
        }

        return {
          outcome: 'DRY_RUN_CREATE_PLANNED',
          creationOutcome: 'NOT_ATTEMPTED',
          taxMode,
          idempotencyKey,
          dryRun: true,
          correlationId,
          crmDealId: input.crmDealId,
          crmAccountId: plan.customer.crmCustomerId,
          dealId: existingDeal?.id ?? null,
          salesOrderId: null,
          zohoSalesOrderId: null,
          zohoSalesOrderNumber: null,
          zohoContactId: plan.customer.zohoContactId,
          booksItemId: plan.booksItem.itemId,
          financials: plan.financials,
          milestones: plan.milestones,
          milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
          taxVerification: plan.taxVerification,
          plannedPayloadPreview: plan.preview,
        };
      }

      // Live execution path under cross-process PostgreSQL lease
      const leaseOwnerId = `${workerId}:${crypto.randomUUID()}`;
      const lease = await acquireLeaseWithBoundedWait({
        input,
        taxMode,
        leaseOwnerId,
        correlationId,
        organizationId,
        idempotencyKey,
      });

      const previousPayload = parseSalesOrderOutboxPayload(lease.previousOutbox?.payload);
      const currentPayload =
        parseSalesOrderOutboxPayload(lease.outbox.payload) ?? {
          outcome: 'IN_PROGRESS',
          taxMode,
          crmDealId: input.crmDealId,
          crmAccountId: null,
          zohoContactId: null,
          organizationId,
          idempotencyKey,
          initialCorrelationId: correlationId,
          lastCorrelationId: correlationId,
          referenceNumber: input.crmDealId,
        };

      let finalizedOutbox = false;
      const completeOutbox = async (
        status: OutboxEventStatus,
        payload: SalesOrderOutboxPayload,
        extra?: { lastError?: string | null; processedAt?: Date | null; attempts?: number }
      ) => {
        await repository.updateOutboxState({
          idempotencyKey,
          workerId: leaseOwnerId,
          status,
          payload,
          releaseLock: true,
          ...(extra?.attempts !== undefined ? { attempts: extra.attempts } : {}),
          ...(extra?.lastError !== undefined ? { lastError: extra.lastError } : {}),
          ...(extra?.processedAt !== undefined ? { processedAt: extra.processedAt } : {}),
        });
        finalizedOutbox = true;
      };

      try {
        // 0. Prevent mixing NATIVE_UAE_VAT and DEMO_SIMULATED_VAT on the same Deal/SalesOrder
        const priorMode =
          lease.existingSalesOrder?.taxMode ??
          lease.existingDeal?.taxMode ??
          previousPayload?.taxMode ??
          null;
        if (priorMode && priorMode !== taxMode) {
          const msg = `Existing Sales Order / Deal record uses taxMode=${priorMode}, refusing to mix with requested taxMode=${taxMode}.`;
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...currentPayload, outcome: 'BLOCKED', lastCorrelationId: correlationId },
            { lastError: msg }
          );
          return {
            outcome: 'BLOCKED_TAX_MODE_MISMATCH',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode,
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: previousPayload?.crmAccountId ?? null,
            dealId: lease.existingDeal?.id ?? null,
            salesOrderId: lease.existingSalesOrder?.id ?? null,
            zohoSalesOrderId: lease.existingSalesOrder?.zohoSalesOrderId ?? null,
            zohoSalesOrderNumber: lease.existingSalesOrder?.zohoSalesOrderNumber ?? null,
            zohoContactId: previousPayload?.zohoContactId ?? null,
            booksItemId: null,
            financials: null,
            milestones: [],
            milestoneAllocationDisclaimer: null,
            taxVerification: null,
            blockerReason: msg,
          };
        }

        // 1. Check existing persisted SalesOrder mapping first
        if (lease.existingSalesOrder?.zohoSalesOrderId) {
          const remote = await books
            .getSalesOrderById(lease.existingSalesOrder.zohoSalesOrderId, {
              correlationId,
            })
            .catch(() => null);

          if (remote?.data) {
            await completeOutbox(
              OutboxEventStatus.COMPLETED,
              {
                ...currentPayload,
                outcome: 'COMPLETED',
                taxMode,
                zohoSalesOrderId: remote.data.salesOrderId,
                zohoSalesOrderNumber: remote.data.salesOrderNumber,
              },
              { processedAt: lease.outbox.processedAt ?? now(), lastError: null }
            );

            return {
              outcome: 'EXISTING_MAPPING',
              creationOutcome: 'NOT_ATTEMPTED',
              taxMode,
              idempotencyKey,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: null,
              dealId: lease.existingDeal?.id ?? lease.existingSalesOrder.dealId,
              salesOrderId: lease.existingSalesOrder.id,
              zohoSalesOrderId: remote.data.salesOrderId,
              zohoSalesOrderNumber: remote.data.salesOrderNumber,
              zohoContactId: remote.data.customerId,
              booksItemId: remote.data.lineItems[0]?.itemId ?? null,
              financials: {
                taxMode,
                subtotalAmount: lease.existingSalesOrder.subtotalAmount.toFixed(2),
                vatRate:
                  taxMode === 'NATIVE_UAE_VAT'
                    ? (lease.existingDeal?.vatRate.toFixed(2) ?? '5.00')
                    : '0.00',
                vatAmount: lease.existingSalesOrder.taxAmount.toFixed(2),
                simulatedVatRate: taxMode === 'DEMO_SIMULATED_VAT' ? '5.00' : '0.00',
                simulatedVatAmount: lease.existingSalesOrder.simulatedVatAmount.toFixed(2),
                totalAmount: lease.existingSalesOrder.totalAmount.toFixed(2),
                currency: lease.existingSalesOrder.currency,
              },
              milestones: [],
              milestoneAllocationDisclaimer:
                taxMode === 'DEMO_SIMULATED_VAT' ? DEMO_BILLING_ALLOCATION_DISCLAIMER : null,
              taxVerification: null,
            };
          }
        }

        // 2. Prior outcome is UNKNOWN -> reconcile ONLY, never issue another POST
        if (previousPayload?.outcome === 'UNKNOWN' && previousPayload.zohoContactId) {
          const reconciled = await reconcileSalesOrderByReference({
            crmDealId: input.crmDealId,
            zohoContactId: previousPayload.zohoContactId,
            correlationId,
          });

          const totalAttempts = (previousPayload.reconciliationAttempts ?? 0) + reconciled.attemptsUsed;

          if (reconciled.matches.length === 1 && lease.existingDeal) {
            const match = reconciled.matches[0];
            const confirmed = await books.getSalesOrderById(match.salesOrderId, { correlationId });
            const verifiedSo = confirmed.data ?? match;

            const savedSo = await repository.upsertSalesOrder({
              idempotencyKey,
              dealId: lease.existingDeal.id,
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
              subtotalAmount: lease.existingDeal.dealValue,
              taxAmount: lease.existingDeal.vatAmount,
              simulatedVatAmount: lease.existingDeal.simulatedVatAmount,
              totalAmount: lease.existingDeal.totalAmount,
              taxMode,
              currency: lease.existingDeal.currency,
              status: mapBooksSalesOrderStatus(verifiedSo.status),
              lastError: null,
              syncedAt: now(),
            });

            await repository.updateDealStatus(
              input.crmDealId,
              DealIntegrationStatus.SYNCED,
              null
            );

            await completeOutbox(
              OutboxEventStatus.COMPLETED,
              {
                ...previousPayload,
                outcome: 'COMPLETED',
                taxMode,
                lastCorrelationId: correlationId,
                zohoSalesOrderId: verifiedSo.salesOrderId,
                zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
                reconciliationAttempts: totalAttempts,
                lastCheckedAt: now().toISOString(),
              },
              { processedAt: now(), lastError: null, attempts: (lease.outbox.attempts ?? 0) + 1 }
            );

            return {
              outcome: 'RECONCILED_AFTER_TIMEOUT',
              creationOutcome: 'RECONCILED',
              taxMode,
              idempotencyKey,
              reconciliationAttempts: totalAttempts,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: previousPayload.crmAccountId ?? null,
              dealId: lease.existingDeal.id,
              salesOrderId: savedSo.id,
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
              zohoContactId: previousPayload.zohoContactId,
              booksItemId: verifiedSo.lineItems[0]?.itemId ?? null,
              financials: {
                taxMode,
                subtotalAmount: lease.existingDeal.dealValue.toFixed(2),
                vatRate: lease.existingDeal.vatRate.toFixed(2),
                vatAmount: lease.existingDeal.vatAmount.toFixed(2),
                simulatedVatRate: taxMode === 'DEMO_SIMULATED_VAT' ? '5.00' : '0.00',
                simulatedVatAmount: lease.existingDeal.simulatedVatAmount.toFixed(2),
                totalAmount: lease.existingDeal.totalAmount.toFixed(2),
                currency: lease.existingDeal.currency,
              },
              milestones: [],
              milestoneAllocationDisclaimer:
                taxMode === 'DEMO_SIMULATED_VAT' ? DEMO_BILLING_ALLOCATION_DISCLAIMER : null,
              taxVerification: null,
            };
          }

          const uncertainReason =
            reconciled.matches.length > 1
              ? `Multiple Zoho Books Sales Orders found referencing CRM Deal ${input.crmDealId}`
              : [
                  `Sales Order creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
                  reconciled.lastSearchError ? `reconcileError=${reconciled.lastSearchError}` : null,
                ]
                  .filter(Boolean)
                  .join('; ');

          await completeOutbox(
            OutboxEventStatus.PENDING,
            {
              ...previousPayload,
              outcome: 'UNKNOWN',
              lastCorrelationId: correlationId,
              reconciliationAttempts: totalAttempts,
              lastCheckedAt: now().toISOString(),
            },
            {
              lastError: uncertainReason,
              attempts: (lease.outbox.attempts ?? 0) + 1,
            }
          );

          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            taxMode,
            idempotencyKey,
            reconciliationAttempts: totalAttempts,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: previousPayload.crmAccountId ?? null,
            dealId: lease.existingDeal?.id ?? null,
            salesOrderId: lease.existingSalesOrder?.id ?? null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: previousPayload.zohoContactId,
            booksItemId: null,
            financials: null,
            milestones: [],
            milestoneAllocationDisclaimer: null,
            taxVerification: null,
            failureReason: uncertainReason,
          };
        }

        // 3. Validate preconditions + tax mode
        const plan = await inspectPreconditionsAndBuildPlan({
          input,
          taxMode,
          correlationId,
          organizationId,
          idempotencyKey,
          dryRun: false,
        });

        if (!plan.ok) {
          await completeOutbox(
            OutboxEventStatus.FAILED,
            {
              ...currentPayload,
              outcome: 'BLOCKED',
              taxMode,
              lastCorrelationId: correlationId,
            },
            { lastError: plan.result.blockerReason ?? 'Pre-flight check blocked Sales Order creation' }
          );
          return plan.result;
        }

        // 3a. Reconcile an already-existing Books order before any create POST.
        // This also covers seeded/demo records that predate the local database.
        const existingRemote = await reconcileSalesOrderByReference({
          crmDealId: input.crmDealId,
          zohoContactId: plan.customer.zohoContactId!,
          correlationId,
        });

        if (existingRemote.matches.length > 1) {
          const reason = `Multiple Zoho Books Sales Orders match CRM Deal ${input.crmDealId}; refusing to create a duplicate.`;
          await completeOutbox(
            OutboxEventStatus.FAILED,
            { ...currentPayload, outcome: 'BLOCKED', taxMode, lastCorrelationId: correlationId },
            { lastError: reason }
          );
          return {
            outcome: 'SYNC_FAILED',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode,
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: plan.customer.crmCustomerId,
            dealId: lease.existingDeal?.id ?? null,
            salesOrderId: lease.existingSalesOrder?.id ?? null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: plan.customer.zohoContactId,
            booksItemId: null,
            financials: plan.financials,
            milestones: plan.milestones,
            milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
            taxVerification: plan.taxVerification,
            failureReason: reason,
          };
        }

        if (existingRemote.matches.length === 0 && input.reconcileOnly) {
          const reason = 'Reconcile-only mode found no existing Books Sales Order; creation was explicitly disabled.';
          await completeOutbox(
            OutboxEventStatus.PENDING,
            { ...currentPayload, outcome: 'BLOCKED', taxMode, lastCorrelationId: correlationId },
            { lastError: reason }
          );
          return {
            outcome: 'BLOCKED_PRECONDITION',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode,
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: plan.customer.crmCustomerId,
            dealId: lease.existingDeal?.id ?? null,
            salesOrderId: lease.existingSalesOrder?.id ?? null,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: plan.customer.zohoContactId,
            booksItemId: null,
            financials: plan.financials,
            milestones: plan.milestones,
            milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
            taxVerification: plan.taxVerification,
            blockerReason: reason,
          };
        }

        if (existingRemote.matches.length === 1) {
          const candidate = existingRemote.matches[0];
          const readBack = await books.getSalesOrderById(candidate.salesOrderId, { correlationId });
          const verifiedSo = readBack.data;

          if (
            !verifiedSo ||
            verifiedSo.customerId !== plan.customer.zohoContactId ||
            verifiedSo.referenceNumber !== input.crmDealId ||
            (verifiedSo.currencyCode ?? '').toUpperCase() !== plan.financials.currency.toUpperCase() ||
            Math.abs(Number(verifiedSo.total) - Number(plan.totalDecimal.toFixed(2))) > 0.01 ||
            !salesOrderLinesMatchPlan(verifiedSo.lineItems ?? [], plan.payload.line_items)
          ) {
            const reason = 'An existing Books Sales Order matched the reference but failed customer/reference/currency/total/line-item verification; no new order was created.';
            await completeOutbox(
              OutboxEventStatus.FAILED,
              { ...currentPayload, outcome: 'BLOCKED', taxMode, lastCorrelationId: correlationId },
              { lastError: reason }
            );
            return {
              outcome: 'SYNC_FAILED',
              creationOutcome: 'NOT_ATTEMPTED',
              taxMode,
              idempotencyKey,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: plan.customer.crmCustomerId,
              dealId: lease.existingDeal?.id ?? null,
              salesOrderId: lease.existingSalesOrder?.id ?? null,
              zohoSalesOrderId: verifiedSo?.salesOrderId ?? candidate.salesOrderId,
              zohoSalesOrderNumber: verifiedSo?.salesOrderNumber ?? candidate.salesOrderNumber,
              zohoContactId: plan.customer.zohoContactId,
              booksItemId: null,
              financials: plan.financials,
              milestones: plan.milestones,
              milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
              taxVerification: plan.taxVerification,
              failureReason: reason,
            };
          }

          const reconciledDeal = await repository.upsertDealAndProduct({
            crmDealId: input.crmDealId,
            customerId: plan.customer.id,
            title: asNonEmptyString(plan.crmDeal.Deal_Name) ?? `Deal ${input.crmDealId}`,
            subtotalAmount: plan.subtotalDecimal,
            vatRate: plan.vatRateDecimal,
            vatAmount: plan.vatAmountDecimal,
            simulatedVatAmount: plan.simulatedVatAmountDecimal,
            totalAmount: plan.totalDecimal,
            taxMode,
            currency: plan.financials.currency,
            stage: asNonEmptyString(plan.crmDeal.Stage) ?? 'Closed Won',
            goLiveDate: parseIsoDateOrNull(plan.crmDeal.Go_live_date),
            closedWonAt: parseIsoDateOrNull(plan.crmDeal.Closing_Date),
            integrationStatus: DealIntegrationStatus.IN_PROGRESS,
            lastError: null,
            lineItem: {
              productMappingId: plan.mapping.id,
              crmLineItemId: String(plan.crmProduct.id),
              crmProductId: plan.mapping.crmProductId,
              productName: asNonEmptyString(plan.crmProduct.Product_Name) ?? plan.booksItem.name,
              quantity: plan.quantityDecimal,
              unitPrice: plan.unitPriceDecimal,
              taxRate: plan.vatRateDecimal,
              lineSubtotal: plan.subtotalDecimal,
              lineTaxAmount: plan.vatAmountDecimal,
              simulatedVatAmount: plan.simulatedVatAmountDecimal,
              lineTotal: plan.subtotalDecimal.add(plan.vatAmountDecimal),
              currency: plan.financials.currency,
            },
          });

          const savedSo = await repository.upsertSalesOrder({
            idempotencyKey,
            dealId: reconciledDeal.id,
            zohoSalesOrderId: verifiedSo.salesOrderId,
            zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
            subtotalAmount: plan.subtotalDecimal,
            taxAmount: plan.vatAmountDecimal,
            simulatedVatAmount: plan.simulatedVatAmountDecimal,
            totalAmount: plan.totalDecimal,
            taxMode,
            currency: plan.financials.currency,
            status: mapBooksSalesOrderStatus(verifiedSo.status),
            lastError: null,
            syncedAt: now(),
          });

          await repository.updateDealStatus(input.crmDealId, DealIntegrationStatus.SYNCED, null);
          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...currentPayload,
              outcome: 'COMPLETED',
              taxMode,
              crmAccountId: plan.customer.crmCustomerId,
              zohoContactId: plan.customer.zohoContactId,
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
              expectedTotal: plan.totalDecimal.toFixed(2),
              lastCorrelationId: correlationId,
            },
            { processedAt: now(), lastError: null }
          );

          return {
            outcome: 'EXISTING_MAPPING',
            creationOutcome: 'NOT_ATTEMPTED',
            taxMode,
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: plan.customer.crmCustomerId,
            dealId: reconciledDeal.id,
            salesOrderId: savedSo.id,
            zohoSalesOrderId: verifiedSo.salesOrderId,
            zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
            zohoContactId: verifiedSo.customerId,
            booksItemId: verifiedSo.lineItems[0]?.itemId ?? null,
            financials: plan.financials,
            milestones: plan.milestones,
            milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
            taxVerification: plan.taxVerification,
          };
        }

        // 4. Persist Deal + DealProduct + Draft SalesOrder + Write-ahead UNKNOWN intent BEFORE POST
        const deal = await repository.upsertDealAndProduct({
          crmDealId: input.crmDealId,
          customerId: plan.customer.id,
          title: asNonEmptyString(plan.crmDeal.Deal_Name) ?? `Deal ${input.crmDealId}`,
          subtotalAmount: plan.subtotalDecimal,
          vatRate: plan.vatRateDecimal,
          vatAmount: plan.vatAmountDecimal,
          simulatedVatAmount: plan.simulatedVatAmountDecimal,
          totalAmount: plan.totalDecimal,
          taxMode,
          currency: plan.financials.currency,
          stage: asNonEmptyString(plan.crmDeal.Stage) ?? 'Closed Won',
          goLiveDate: parseIsoDateOrNull(plan.crmDeal.Go_live_date),
          closedWonAt: parseIsoDateOrNull(plan.crmDeal.Closing_Date),
          integrationStatus: DealIntegrationStatus.IN_PROGRESS,
          lastError: null,
          lineItem: {
            productMappingId: plan.mapping.id,
            crmLineItemId: String(plan.crmProduct.id),
            crmProductId: plan.mapping.crmProductId,
            productName:
              asNonEmptyString(plan.crmProduct.Product_Name) ?? plan.booksItem.name,
            quantity: plan.quantityDecimal,
            unitPrice: plan.unitPriceDecimal,
            taxRate: plan.vatRateDecimal,
            lineSubtotal: plan.subtotalDecimal,
            lineTaxAmount: plan.vatAmountDecimal,
            simulatedVatAmount: plan.simulatedVatAmountDecimal,
            lineTotal: plan.subtotalDecimal.add(plan.vatAmountDecimal),
            currency: plan.financials.currency,
          },
        });

        const draftSalesOrder = await repository.upsertSalesOrder({
          idempotencyKey,
          dealId: deal.id,
          zohoSalesOrderId: lease.existingSalesOrder?.zohoSalesOrderId ?? null,
          zohoSalesOrderNumber: lease.existingSalesOrder?.zohoSalesOrderNumber ?? null,
          subtotalAmount: plan.subtotalDecimal,
          taxAmount: plan.vatAmountDecimal,
          simulatedVatAmount: plan.simulatedVatAmountDecimal,
          totalAmount: plan.totalDecimal,
          taxMode,
          currency: plan.financials.currency,
          status: SalesOrderStatus.DRAFT,
          lastError: null,
          syncedAt: null,
        });

        const writeAheadPayload: SalesOrderOutboxPayload = {
          ...currentPayload,
          outcome: 'UNKNOWN',
          taxMode,
          crmAccountId: plan.customer.crmCustomerId,
          zohoContactId: plan.customer.zohoContactId,
          expectedTotal: plan.totalDecimal.toFixed(2),
          postAttemptStartedAt: now().toISOString(),
        };

        const armedOutbox = await repository.updateOutboxState({
          idempotencyKey,
          workerId: leaseOwnerId,
          status: OutboxEventStatus.PROCESSING,
          attempts: (lease.outbox.attempts ?? 0) + 1,
          releaseLock: false,
          payload: writeAheadPayload,
        });

        try {
          const created = await books.createSalesOrder(plan.payload, {
            correlationId,
            idempotencyKey,
          });

          let verifiedSo: BooksSalesOrderRecord | null = null;
          try {
            const readBack = await books.getSalesOrderById(created.data.salesOrderId, {
              correlationId,
            });
            verifiedSo = readBack.data;
          } catch {
            verifiedSo = null;
          }

          if (!verifiedSo?.salesOrderId) {
            throw new ZohoApiRequestError(
              `Created Books Sales Order ${created.data.salesOrderId} could not yet be confirmed via read-back`,
              502,
              'ZOHO_BOOKS_SALESORDER_UNCONFIRMED',
              {
                httpStatus: null,
                endpoint: `/books/v3/salesorders/${created.data.salesOrderId}`,
                durationMs: 0,
                retryCount: 0,
                isUncertainOutcome: true,
              }
            );
          }

          const savedSo = await repository.upsertSalesOrder({
            idempotencyKey,
            dealId: deal.id,
            zohoSalesOrderId: verifiedSo.salesOrderId,
            zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
            subtotalAmount: plan.subtotalDecimal,
            taxAmount: plan.vatAmountDecimal,
            simulatedVatAmount: plan.simulatedVatAmountDecimal,
            totalAmount: plan.totalDecimal,
            taxMode,
            currency: plan.financials.currency,
            status: mapBooksSalesOrderStatus(verifiedSo.status),
            lastError: null,
            syncedAt: now(),
          });

          await repository.updateDealStatus(input.crmDealId, DealIntegrationStatus.SYNCED, null);

          await completeOutbox(
            OutboxEventStatus.COMPLETED,
            {
              ...writeAheadPayload,
              outcome: 'COMPLETED',
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
            },
            { processedAt: now(), lastError: null }
          );

          return {
            outcome: 'CREATED',
            creationOutcome: 'CREATED',
            taxMode,
            idempotencyKey,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: plan.customer.crmCustomerId,
            dealId: deal.id,
            salesOrderId: savedSo.id,
            zohoSalesOrderId: verifiedSo.salesOrderId,
            zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
            zohoContactId: plan.customer.zohoContactId,
            booksItemId: plan.booksItem.itemId,
            financials: plan.financials,
            milestones: plan.milestones,
            milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
            taxVerification: plan.taxVerification,
          };
        } catch (postError) {
          const safeFailure =
            redactErrorMessage(
              postError instanceof Error ? postError : 'Books Sales Order creation failed'
            ) ?? 'Books Sales Order creation failed';

          if (isDefinitiveClientRejection(postError)) {
            await repository.upsertSalesOrder({
              idempotencyKey,
              dealId: deal.id,
              zohoSalesOrderId: null,
              zohoSalesOrderNumber: null,
              subtotalAmount: plan.subtotalDecimal,
              taxAmount: plan.vatAmountDecimal,
              simulatedVatAmount: plan.simulatedVatAmountDecimal,
              totalAmount: plan.totalDecimal,
              taxMode,
              currency: plan.financials.currency,
              status: SalesOrderStatus.FAILED,
              lastError: safeFailure,
              syncedAt: null,
            });
            await repository.updateDealStatus(
              input.crmDealId,
              DealIntegrationStatus.FAILED,
              safeFailure
            );
            await completeOutbox(
              OutboxEventStatus.FAILED,
              {
                ...writeAheadPayload,
                outcome: 'FAILED',
              },
              { lastError: safeFailure }
            );

            return {
              outcome: 'SYNC_FAILED',
              creationOutcome: 'FAILED',
              taxMode,
              idempotencyKey,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: plan.customer.crmCustomerId,
              dealId: deal.id,
              salesOrderId: draftSalesOrder.id,
              zohoSalesOrderId: null,
              zohoSalesOrderNumber: null,
              zohoContactId: plan.customer.zohoContactId,
              booksItemId: plan.booksItem.itemId,
              financials: plan.financials,
              milestones: plan.milestones,
              milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
              taxVerification: plan.taxVerification,
              failureReason: safeFailure,
            };
          }

          const reconciled = await reconcileSalesOrderByReference({
            crmDealId: input.crmDealId,
            zohoContactId: plan.customer.zohoContactId!,
            correlationId,
          });

          if (reconciled.matches.length === 1) {
            const match = reconciled.matches[0];
            const confirmed = await books
              .getSalesOrderById(match.salesOrderId, { correlationId })
              .catch(() => null);
            const verifiedSo = confirmed?.data ?? match;

            const savedSo = await repository.upsertSalesOrder({
              idempotencyKey,
              dealId: deal.id,
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
              subtotalAmount: plan.subtotalDecimal,
              taxAmount: plan.vatAmountDecimal,
              simulatedVatAmount: plan.simulatedVatAmountDecimal,
              totalAmount: plan.totalDecimal,
              taxMode,
              currency: plan.financials.currency,
              status: mapBooksSalesOrderStatus(verifiedSo.status),
              lastError: null,
              syncedAt: now(),
            });

            await repository.updateDealStatus(
              input.crmDealId,
              DealIntegrationStatus.SYNCED,
              null
            );

            await completeOutbox(
              OutboxEventStatus.COMPLETED,
              {
                ...writeAheadPayload,
                outcome: 'COMPLETED',
                zohoSalesOrderId: verifiedSo.salesOrderId,
                zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
                reconciliationAttempts: reconciled.attemptsUsed,
                lastCheckedAt: now().toISOString(),
              },
              { processedAt: now(), lastError: null, attempts: armedOutbox.attempts }
            );

            return {
              outcome: 'RECONCILED_AFTER_TIMEOUT',
              creationOutcome: 'RECONCILED',
              taxMode,
              idempotencyKey,
              reconciliationAttempts: reconciled.attemptsUsed,
              dryRun: false,
              correlationId,
              crmDealId: input.crmDealId,
              crmAccountId: plan.customer.crmCustomerId,
              dealId: deal.id,
              salesOrderId: savedSo.id,
              zohoSalesOrderId: verifiedSo.salesOrderId,
              zohoSalesOrderNumber: verifiedSo.salesOrderNumber,
              zohoContactId: plan.customer.zohoContactId,
              booksItemId: plan.booksItem.itemId,
              financials: plan.financials,
              milestones: plan.milestones,
              milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
              taxVerification: plan.taxVerification,
            };
          }

          const uncertainReason = [
            `Sales Order creation outcome in Zoho Books is UNKNOWN and requires reconciliation before any retry`,
            `createError=${safeFailure}`,
            reconciled.lastSearchError ? `reconcileError=${reconciled.lastSearchError}` : null,
          ]
            .filter(Boolean)
            .join('; ');

          await repository.updateDealStatus(
            input.crmDealId,
            DealIntegrationStatus.FAILED,
            uncertainReason
          );

          await completeOutbox(
            OutboxEventStatus.PENDING,
            {
              ...writeAheadPayload,
              outcome: 'UNKNOWN',
              reconciliationAttempts: reconciled.attemptsUsed,
              lastCheckedAt: now().toISOString(),
            },
            { lastError: uncertainReason, attempts: armedOutbox.attempts }
          );

          return {
            outcome: 'UNKNOWN_PENDING_RECONCILIATION',
            creationOutcome: 'UNKNOWN',
            taxMode,
            idempotencyKey,
            reconciliationAttempts: reconciled.attemptsUsed,
            dryRun: false,
            correlationId,
            crmDealId: input.crmDealId,
            crmAccountId: plan.customer.crmCustomerId,
            dealId: deal.id,
            salesOrderId: draftSalesOrder.id,
            zohoSalesOrderId: null,
            zohoSalesOrderNumber: null,
            zohoContactId: plan.customer.zohoContactId,
            booksItemId: plan.booksItem.itemId,
            financials: plan.financials,
            milestones: plan.milestones,
            milestoneAllocationDisclaimer: plan.milestoneAllocationDisclaimer,
            taxVerification: plan.taxVerification,
            failureReason: uncertainReason,
          };
        }
      } finally {
        if (!finalizedOutbox) {
          const latest = await repository.findOutboxByIdempotencyKey(idempotencyKey);
          const latestPayload = parseSalesOrderOutboxPayload(latest?.payload) ?? currentPayload;
          const preserveUnknown = latestPayload.outcome === 'UNKNOWN';
          await repository
            .updateOutboxState({
              idempotencyKey,
              workerId: leaseOwnerId,
              status: preserveUnknown ? OutboxEventStatus.PENDING : OutboxEventStatus.FAILED,
              payload: preserveUnknown ? latestPayload : { ...latestPayload, outcome: 'FAILED' },
              releaseLock: true,
              lastError:
                latest?.lastError ??
                (preserveUnknown
                  ? 'Sales Order sync interrupted in UNKNOWN state'
                  : 'Sales Order sync aborted'),
            })
            .catch(() => {});
        }
      }
      });
    },
  };
}

export const salesOrderSyncService = createSalesOrderSyncService();
