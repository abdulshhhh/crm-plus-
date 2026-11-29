import {
  IntegrationEventStatus,
  InvoiceStatus,
  OAuthProvider,
  OutboxEventStatus,
  PaymentStatus,
  Prisma,
  type ApiLog,
  type Customer,
  type Deal,
  type IntegrationEvent,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import {
  REDACTED_VALUE,
  redactErrorMessage,
  redactHeaders,
  redactSensitiveData,
} from '../../lib/redaction';
import { AppError } from '../../middleware/errorHandler';
import {
  roundCurrency,
  toDecimal,
} from './financialCalculator';
import {
  createZohoQuotaGuard,
  zohoQuotaGuard,
  type QuotaCircuitState,
  type ZohoQuotaGuard,
} from '../../lib/zohoQuotaGuard';
import {
  computeDealFinancialMetrics,
  type DealFinancialGraph,
} from '../payments/paymentSyncService';
import { booksReverseSyncService } from '../reconciliation/reverseSyncService';

const ZERO = new Prisma.Decimal('0.00');
const DEFAULT_MAX_EVENT_RETRY_ATTEMPTS = 5;

const EXTRA_PII_KEY_PATTERN =
  /^(email|phone|mobile|telephone|fax|address|street|billing_?address|shipping_?address|contact_?persons|first_?name|last_?name|full_?name|trn|tax_?id|pan|ssn|passport)$/i;

function sanitizeForDashboard(value: unknown, seen = new WeakSet<object>()): unknown {
  const secretRedacted = redactSensitiveData(value);
  if (secretRedacted === null || secretRedacted === undefined) return secretRedacted;
  if (typeof secretRedacted !== 'object') return secretRedacted;
  if (secretRedacted instanceof Date) return secretRedacted.toISOString();
  if (seen.has(secretRedacted as object)) return '[Circular]';
  seen.add(secretRedacted as object);

  if (Array.isArray(secretRedacted)) {
    return secretRedacted.map((item) => sanitizeForDashboard(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(secretRedacted as Record<string, unknown>)) {
    if (EXTRA_PII_KEY_PATTERN.test(k.replace(/-/g, '_'))) {
      out[k] = REDACTED_VALUE;
    } else {
      out[k] = sanitizeForDashboard(v, seen);
    }
  }
  return out;
}

function toUtcMidnightMs(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export interface AgingBuckets {
  current: string;
  days1To30: string;
  days31To60: string;
  days61To90: string;
  days90Plus: string;
  totalOutstanding: string;
  totalOverdue: string;
}

export interface CustomerCollectionsAgingRow extends AgingBuckets {
  customerId: string;
  customerName: string;
  crmCustomerId: string | null;
  zohoContactId: string | null;
  currency: string;
  openInvoiceCount: number;
  overdueInvoiceCount: number;
  collectionStatus: 'CURRENT' | 'OVERDUE' | 'CRITICAL_90_PLUS';
  oldestUnpaidInvoice: {
    invoiceId: string;
    zohoInvoiceNumber: string | null;
    crmDealId: string;
    dealTitle: string;
    dueDate: string | null;
    daysPastDue: number;
    unpaidBalance: string;
  } | null;
  relatedDeals: Array<{
    crmDealId: string;
    dealTitle: string;
    zohoSalesOrderId: string | null;
    zohoSalesOrderNumber: string | null;
  }>;
  invoices: Array<{
    invoiceId: string;
    zohoInvoiceId: string | null;
    zohoInvoiceNumber: string | null;
    zohoSalesOrderId: string | null;
    zohoSalesOrderNumber: string | null;
    crmDealId: string;
    dealTitle: string;
    status: InvoiceStatus;
    dueDate: string | null;
    daysPastDue: number;
    bucket: 'current' | 'days1To30' | 'days31To60' | 'days61To90' | 'days90Plus';
    originalAmount: string;
    collectedAmount: string;
    unpaidBalance: string;
  }>;
}

export interface CollectionsAgingReport {
  asOfDate: string;
  currency: string;
  totals: AgingBuckets;
  customers: CustomerCollectionsAgingRow[];
}

export interface OverviewDealRow {
  id: string;
  crmDealId: string;
  title: string;
  customerId: string;
  customerName: string;
  zohoContactId: string | null;
  zohoSalesOrderId: string | null;
  zohoSalesOrderNumber: string | null;
  taxMode: string;
  currency: string;
  contractSubtotalAmount: string;
  actualTaxAmount: string;
  simulatedVatAmount: string;
  salesOrderTotal: string;
  totalInvoiced: string;
  totalCollected: string;
  unpaidInvoicedAmount: string;
  uninvoicedAmount: string;
  overdueAmount: string;
  outstandingInvoiceCount: number;
  invoicedPercentage: string;
  collectedPercentage: string;
  nextDueDate: string | null;
  integrationStatus: string;
  lastError: string | null;
}

export interface OperatorVisibilitySummary {
  pendingOutboxJobs: number;
  failedOutboxJobs: number;
  failedWebhookEvents: number;
  dealsOnHoldCount: number;
  ambiguousCustomersCount: number;
}

export interface StatusSummaryItem {
  status: string;
  count: number;
  amount: string;
}

export interface FinanceOverviewResponse {
  generatedAt: string;
  configuredTaxMode: 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';
  currency: string;
  containsSimulatedTaxCharges: boolean;
  metrics: {
    totalSalesOrderValue: string;
    totalInvoiced: string;
    totalCollected: string;
    unpaidInvoicedAmount: string;
    uninvoicedAmount: string;
    overdueAmount: string;
    invoicedPercentage: string;
    collectedPercentage: string;
  };
  invoiceStatusSummary: StatusSummaryItem[];
  paymentStatusSummary: StatusSummaryItem[];
  deals: OverviewDealRow[];
  collectionsAging: CollectionsAgingReport;
  quotaStatus?: QuotaCircuitState[];
  operatorSummary?: OperatorVisibilitySummary;
}

export type DealGraphInput = {
  deal: Deal & {
    customer: Customer;
    salesOrders: SalesOrder[];
    milestones: Milestone[];
  };
  invoices: Array<
    Invoice & {
      paymentAllocations: Array<PaymentAllocation & { payment: Payment }>;
    }
  >;
};

export function computeCollectionsAging(params: {
  graphs: DealGraphInput[];
  asOf?: Date;
}): CollectionsAgingReport {
  const asOf = params.asOf ?? new Date();
  const asOfMidnight = toUtcMidnightMs(asOf);
  const asOfDate = asOf.toISOString().slice(0, 10);

  interface MutableCustomerAging {
    customerId: string;
    customerName: string;
    crmCustomerId: string | null;
    zohoContactId: string | null;
    currency: string;
    openInvoiceCount: number;
    overdueInvoiceCount: number;
    current: Prisma.Decimal;
    days1To30: Prisma.Decimal;
    days31To60: Prisma.Decimal;
    days61To90: Prisma.Decimal;
    days90Plus: Prisma.Decimal;
    totalOutstanding: Prisma.Decimal;
    totalOverdue: Prisma.Decimal;
    invoices: CustomerCollectionsAgingRow['invoices'];
  }

  const customerMap = new Map<string, MutableCustomerAging>();
  let totalCurrent = ZERO;
  let total1To30 = ZERO;
  let total31To60 = ZERO;
  let total61To90 = ZERO;
  let total90Plus = ZERO;
  let totalOutstanding = ZERO;
  let totalOverdue = ZERO;

  const seenInvoiceIds = new Set<string>();

  for (const graph of params.graphs) {
    const cust = graph.deal.customer;
    let bucket = customerMap.get(cust.id);
    if (!bucket) {
      bucket = {
        customerId: cust.id,
        customerName: cust.companyName ?? cust.name,
        crmCustomerId: cust.crmCustomerId,
        zohoContactId: cust.zohoContactId,
        currency: cust.currency,
        openInvoiceCount: 0,
        overdueInvoiceCount: 0,
        current: ZERO,
        days1To30: ZERO,
        days31To60: ZERO,
        days61To90: ZERO,
        days90Plus: ZERO,
        totalOutstanding: ZERO,
        totalOverdue: ZERO,
        invoices: [],
      };
      customerMap.set(cust.id, bucket);
    }

    for (const inv of graph.invoices) {
      if (seenInvoiceIds.has(inv.id)) continue;
      seenInvoiceIds.add(inv.id);

      if (
        inv.status === InvoiceStatus.VOID ||
        inv.status === InvoiceStatus.DELETED ||
        inv.status === InvoiceStatus.FAILED
      ) {
        continue;
      }

      // Compute from unpaid balance ONLY, never original invoice total
      const unpaidBalance = roundCurrency(toDecimal(inv.balanceDue));
      if (unpaidBalance.lte(ZERO)) {
        continue;
      }

      const daysPastDue = inv.dueDate
        ? Math.floor((asOfMidnight - toUtcMidnightMs(inv.dueDate)) / 86_400_000)
        : 0;

      let bucketName: 'current' | 'days1To30' | 'days31To60' | 'days61To90' | 'days90Plus';
      if (daysPastDue <= 0) {
        bucketName = 'current';
        bucket.current = bucket.current.add(unpaidBalance);
        totalCurrent = totalCurrent.add(unpaidBalance);
      } else if (daysPastDue <= 30) {
        bucketName = 'days1To30';
        bucket.days1To30 = bucket.days1To30.add(unpaidBalance);
        total1To30 = total1To30.add(unpaidBalance);
      } else if (daysPastDue <= 60) {
        bucketName = 'days31To60';
        bucket.days31To60 = bucket.days31To60.add(unpaidBalance);
        total31To60 = total31To60.add(unpaidBalance);
      } else if (daysPastDue <= 90) {
        bucketName = 'days61To90';
        bucket.days61To90 = bucket.days61To90.add(unpaidBalance);
        total61To90 = total61To90.add(unpaidBalance);
      } else {
        bucketName = 'days90Plus';
        bucket.days90Plus = bucket.days90Plus.add(unpaidBalance);
        total90Plus = total90Plus.add(unpaidBalance);
      }

      bucket.openInvoiceCount += 1;
      bucket.totalOutstanding = bucket.totalOutstanding.add(unpaidBalance);
      totalOutstanding = totalOutstanding.add(unpaidBalance);

      if (daysPastDue > 0) {
        bucket.overdueInvoiceCount += 1;
        bucket.totalOverdue = bucket.totalOverdue.add(unpaidBalance);
        totalOverdue = totalOverdue.add(unpaidBalance);
      }

      const primarySo =
        graph.deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ??
        graph.deal.salesOrders[0];
      const originalAmount = roundCurrency(toDecimal(inv.amount));
      const collectedAmount = originalAmount.sub(unpaidBalance);

      bucket.invoices.push({
        invoiceId: inv.id,
        zohoInvoiceId: inv.zohoInvoiceId,
        zohoInvoiceNumber: inv.zohoInvoiceNumber,
        zohoSalesOrderId: primarySo?.zohoSalesOrderId ?? null,
        zohoSalesOrderNumber: primarySo?.zohoSalesOrderNumber ?? null,
        crmDealId: graph.deal.crmDealId,
        dealTitle: graph.deal.title,
        status: inv.status,
        dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : null,
        daysPastDue: Math.max(0, daysPastDue),
        bucket: bucketName,
        originalAmount: originalAmount.toFixed(2),
        collectedAmount: (collectedAmount.gt(ZERO) ? collectedAmount : ZERO).toFixed(2),
        unpaidBalance: unpaidBalance.toFixed(2),
      });
    }
  }

  const customers: CustomerCollectionsAgingRow[] = Array.from(customerMap.values())
    .map((c) => {
      const sortedByOldest = [...c.invoices].sort((a, b) => {
        if (b.daysPastDue !== a.daysPastDue) return b.daysPastDue - a.daysPastDue;
        if (a.dueDate && b.dueDate) return a.dueDate.localeCompare(b.dueDate);
        if (a.dueDate) return -1;
        if (b.dueDate) return 1;
        return a.invoiceId.localeCompare(b.invoiceId);
      });
      const oldest = sortedByOldest[0] ?? null;
      const dealMap = new Map<
        string,
        {
          crmDealId: string;
          dealTitle: string;
          zohoSalesOrderId: string | null;
          zohoSalesOrderNumber: string | null;
        }
      >();
      for (const inv of c.invoices) {
        if (!dealMap.has(inv.crmDealId)) {
          dealMap.set(inv.crmDealId, {
            crmDealId: inv.crmDealId,
            dealTitle: inv.dealTitle,
            zohoSalesOrderId: inv.zohoSalesOrderId,
            zohoSalesOrderNumber: inv.zohoSalesOrderNumber,
          });
        }
      }

      const collectionStatus: 'CURRENT' | 'OVERDUE' | 'CRITICAL_90_PLUS' = c.days90Plus.gt(ZERO)
        ? 'CRITICAL_90_PLUS'
        : c.totalOverdue.gt(ZERO)
          ? 'OVERDUE'
          : 'CURRENT';

      return {
        customerId: c.customerId,
        customerName: c.customerName,
        crmCustomerId: c.crmCustomerId,
        zohoContactId: c.zohoContactId,
        currency: c.currency,
        openInvoiceCount: c.openInvoiceCount,
        overdueInvoiceCount: c.overdueInvoiceCount,
        collectionStatus,
        oldestUnpaidInvoice: oldest
          ? {
              invoiceId: oldest.invoiceId,
              zohoInvoiceNumber: oldest.zohoInvoiceNumber,
              crmDealId: oldest.crmDealId,
              dealTitle: oldest.dealTitle,
              dueDate: oldest.dueDate,
              daysPastDue: oldest.daysPastDue,
              unpaidBalance: oldest.unpaidBalance,
            }
          : null,
        relatedDeals: Array.from(dealMap.values()),
        current: c.current.toFixed(2),
        days1To30: c.days1To30.toFixed(2),
        days31To60: c.days31To60.toFixed(2),
        days61To90: c.days61To90.toFixed(2),
        days90Plus: c.days90Plus.toFixed(2),
        totalOutstanding: c.totalOutstanding.toFixed(2),
        totalOverdue: c.totalOverdue.toFixed(2),
        invoices: c.invoices,
      };
    })
    .sort((a, b) => Number(b.totalOutstanding) - Number(a.totalOutstanding));

  return {
    asOfDate,
    currency: customers[0]?.currency ?? 'AED',
    totals: {
      current: totalCurrent.toFixed(2),
      days1To30: total1To30.toFixed(2),
      days31To60: total31To60.toFixed(2),
      days61To90: total61To90.toFixed(2),
      days90Plus: total90Plus.toFixed(2),
      totalOutstanding: totalOutstanding.toFixed(2),
      totalOverdue: totalOverdue.toFixed(2),
    },
    customers,
  };
}

export function buildFinanceOverview(params: {
  graphs: DealGraphInput[];
  payments: Payment[];
  asOf?: Date;
  configuredTaxMode?: 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';
}): FinanceOverviewResponse {
  const now = params.asOf ?? new Date();
  const configuredTaxMode = params.configuredTaxMode ?? env.DEMO_TAX_MODE;

  let totalSalesOrderValue = ZERO;
  let totalInvoiced = ZERO;
  let totalCollected = ZERO;
  let unpaidInvoicedAmount = ZERO;
  let uninvoicedAmount = ZERO;
  let overdueAmount = ZERO;
  let containsSimulatedTaxCharges = false;

  const invoiceBuckets = new Map<string, { count: number; amount: Prisma.Decimal }>();
  const paymentBuckets = new Map<string, { count: number; amount: Prisma.Decimal }>();
  const seenInvoices = new Set<string>();

  const deals: OverviewDealRow[] = params.graphs.map((graph) => {
    const { deal, invoices } = graph;
    const primarySo = deal.salesOrders.find((so) => Boolean(so.zohoSalesOrderId)) ?? deal.salesOrders[0];
    const metrics = computeDealFinancialMetrics({
      graph: graph as DealFinancialGraph,
      now,
    });

    if (deal.taxMode === 'DEMO_SIMULATED_VAT') {
      containsSimulatedTaxCharges = true;
    }

    totalSalesOrderValue = totalSalesOrderValue.add(toDecimal(metrics.salesOrderTotal));
    totalInvoiced = totalInvoiced.add(toDecimal(metrics.totalInvoiced));
    totalCollected = totalCollected.add(toDecimal(metrics.totalCollected));
    unpaidInvoicedAmount = unpaidInvoicedAmount.add(toDecimal(metrics.unpaidInvoicedAmount));
    uninvoicedAmount = uninvoicedAmount.add(toDecimal(metrics.uninvoicedAmount));
    overdueAmount = overdueAmount.add(toDecimal(metrics.overdueAmount));

    for (const inv of invoices) {
      if (seenInvoices.has(inv.id)) continue;
      seenInvoices.add(inv.id);
      const entry = invoiceBuckets.get(inv.status) ?? { count: 0, amount: ZERO };
      entry.count += 1;
      entry.amount = entry.amount.add(roundCurrency(toDecimal(inv.amount)));
      invoiceBuckets.set(inv.status, entry);
    }

    return {
      id: deal.id,
      crmDealId: deal.crmDealId,
      title: deal.title,
      customerId: deal.customerId,
      customerName: deal.customer.companyName ?? deal.customer.name,
      zohoContactId: deal.customer.zohoContactId,
      zohoSalesOrderId: primarySo?.zohoSalesOrderId ?? null,
      zohoSalesOrderNumber: primarySo?.zohoSalesOrderNumber ?? null,
      taxMode: deal.taxMode,
      currency: deal.currency,
      contractSubtotalAmount: roundCurrency(toDecimal(deal.dealValue)).toFixed(2),
      actualTaxAmount:
        deal.taxMode === 'NATIVE_UAE_VAT'
          ? roundCurrency(toDecimal(deal.vatAmount)).toFixed(2)
          : '0.00',
      simulatedVatAmount:
        deal.taxMode === 'DEMO_SIMULATED_VAT'
          ? roundCurrency(toDecimal(deal.simulatedVatAmount)).toFixed(2)
          : '0.00',
      salesOrderTotal: metrics.salesOrderTotal,
      totalInvoiced: metrics.totalInvoiced,
      totalCollected: metrics.totalCollected,
      unpaidInvoicedAmount: metrics.unpaidInvoicedAmount,
      uninvoicedAmount: metrics.uninvoicedAmount,
      overdueAmount: metrics.overdueAmount,
      outstandingInvoiceCount: metrics.outstandingInvoiceCount,
      invoicedPercentage: metrics.invoicedPercentage,
      collectedPercentage: metrics.collectedPercentage,
      nextDueDate: metrics.nextDueDate,
      integrationStatus: deal.integrationStatus,
      lastError: deal.lastError ? redactErrorMessage(deal.lastError) ?? null : null,
    };
  });

  for (const pay of params.payments) {
    const entry = paymentBuckets.get(pay.status) ?? { count: 0, amount: ZERO };
    entry.count += 1;
    entry.amount = entry.amount.add(roundCurrency(toDecimal(pay.amount)));
    paymentBuckets.set(pay.status, entry);
  }

  const HUNDRED = new Prisma.Decimal('100');
  const overallInvoicedPct = totalSalesOrderValue.gt(ZERO)
    ? roundCurrency(totalInvoiced.div(totalSalesOrderValue).mul(HUNDRED))
    : ZERO;
  const overallCollectedPct = totalSalesOrderValue.gt(ZERO)
    ? roundCurrency(totalCollected.div(totalSalesOrderValue).mul(HUNDRED))
    : ZERO;

  const collectionsAging = computeCollectionsAging({
    graphs: params.graphs,
    asOf: now,
  });

  return {
    generatedAt: now.toISOString(),
    configuredTaxMode,
    currency: deals[0]?.currency ?? 'AED',
    containsSimulatedTaxCharges,
    metrics: {
      totalSalesOrderValue: totalSalesOrderValue.toFixed(2),
      totalInvoiced: totalInvoiced.toFixed(2),
      totalCollected: totalCollected.toFixed(2),
      unpaidInvoicedAmount: unpaidInvoicedAmount.toFixed(2),
      uninvoicedAmount: uninvoicedAmount.toFixed(2),
      overdueAmount: overdueAmount.toFixed(2),
      invoicedPercentage: overallInvoicedPct.toFixed(2),
      collectedPercentage: overallCollectedPct.toFixed(2),
    },
    invoiceStatusSummary: Array.from(invoiceBuckets.entries()).map(([status, v]) => ({
      status,
      count: v.count,
      amount: v.amount.toFixed(2),
    })),
    paymentStatusSummary: Array.from(paymentBuckets.entries()).map(([status, v]) => ({
      status,
      count: v.count,
      amount: v.amount.toFixed(2),
    })),
    deals,
    collectionsAging,
  };
}

export interface ApiLogDto {
  id: string;
  provider: OAuthProvider;
  dealId: string | null;
  crmDealId: string | null;
  correlationId: string;
  idempotencyKey: string | null;
  method: string;
  endpoint: string;
  requestHeaders: unknown;
  requestBody: unknown;
  responseStatus: number | null;
  responseBody: unknown;
  durationMs: number;
  retryCount: number;
  isSuccess: boolean;
  errorMessage: string | null;
  createdAt: string;
}

export interface IntegrationEventDto {
  id: string;
  source: string;
  kind: 'WEBHOOK_EVENT' | 'OUTBOX_JOB';
  eventType: string;
  externalEventId: string | null;
  idempotencyKey: string;
  correlationId: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  retryable: boolean;
  lastError: string | null;
  receivedAt: string;
  processedAt: string | null;
  payloadSummary: unknown;
}

export function serializeApiLog(
  row: ApiLog & { deal?: { crmDealId: string } | null }
): ApiLogDto {
  return {
    id: row.id,
    provider: row.provider,
    dealId: row.dealId,
    crmDealId: row.crmDealId ?? row.deal?.crmDealId ?? null,
    correlationId: row.correlationId,
    idempotencyKey: row.idempotencyKey,
    method: row.method,
    endpoint: String(redactSensitiveData(row.endpoint)),
    requestHeaders: redactHeaders(
      (row.requestHeaders as Record<string, unknown> | null) ?? undefined
    ) ?? null,
    requestBody: sanitizeForDashboard(row.requestBody),
    responseStatus: row.responseStatus,
    responseBody: sanitizeForDashboard(row.responseBody),
    durationMs: row.durationMs,
    retryCount: row.retryCount,
    isSuccess: row.isSuccess,
    errorMessage: row.errorMessage ? redactErrorMessage(row.errorMessage) ?? null : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeIntegrationEvent(evt: IntegrationEvent): IntegrationEventDto {
  return {
    id: evt.id,
    source: evt.source,
    kind: 'WEBHOOK_EVENT',
    eventType: evt.eventType,
    externalEventId: evt.externalEventId,
    idempotencyKey: evt.idempotencyKey,
    correlationId: evt.correlationId,
    status: evt.status,
    attempts: evt.attempts,
    maxAttempts: DEFAULT_MAX_EVENT_RETRY_ATTEMPTS,
    retryable:
      evt.status === IntegrationEventStatus.FAILED &&
      evt.attempts < DEFAULT_MAX_EVENT_RETRY_ATTEMPTS,
    lastError: evt.lastError ? redactErrorMessage(evt.lastError) ?? null : null,
    receivedAt: evt.receivedAt.toISOString(),
    processedAt: evt.processedAt ? evt.processedAt.toISOString() : null,
    payloadSummary: sanitizeForDashboard(evt.payload),
  };
}

export function serializeOutboxEvent(outbox: OutboxEvent): IntegrationEventDto {
  return {
    id: outbox.id,
    source: 'SYSTEM',
    kind: 'OUTBOX_JOB',
    eventType: outbox.eventType,
    externalEventId: null,
    idempotencyKey: outbox.idempotencyKey,
    correlationId: outbox.correlationId,
    status: outbox.status,
    attempts: outbox.attempts,
    maxAttempts: outbox.maxAttempts,
    retryable: false,
    lastError: outbox.lastError ? redactErrorMessage(outbox.lastError) ?? null : null,
    receivedAt: outbox.createdAt.toISOString(),
    processedAt: outbox.processedAt ? outbox.processedAt.toISOString() : null,
    payloadSummary: sanitizeForDashboard(outbox.payload),
  };
}

export interface ApiLogQueryFilters {
  page: number;
  pageSize: number;
  provider?: OAuthProvider;
  status?: 'SUCCESS' | 'FAILED';
  deal?: string;
  search?: string;
}

export interface PaginatedApiLogsResponse {
  items: ApiLogDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface IntegrationEventsQueryFilters {
  page: number;
  pageSize: number;
  status?: IntegrationEventStatus;
}

export interface PaginatedIntegrationEventsResponse {
  items: IntegrationEventDto[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
}

export interface DealDetailResponse {
  deal: OverviewDealRow & {
    stage: string;
    goLiveDate: string | null;
    closedWonAt: string | null;
  };
  salesOrders: Array<{
    id: string;
    zohoSalesOrderId: string | null;
    zohoSalesOrderNumber: string | null;
    subtotalAmount: string;
    taxAmount: string;
    simulatedVatAmount: string;
    totalAmount: string;
    taxMode: string;
    currency: string;
    status: string;
    syncedAt: string | null;
    lastError: string | null;
  }>;
  milestones: Array<{
    id: string;
    sequenceOrder: number;
    milestoneType: string;
    label: string | null;
    percentage: string;
    subtotalAmount: string;
    taxAmount: string;
    simulatedVatAmount: string;
    amount: string;
    taxMode: string;
    dueDate: string | null;
    triggerStatus: string;
    invoiceStatus: string;
  }>;
  invoices: Array<{
    id: string;
    zohoInvoiceId: string | null;
    zohoInvoiceNumber: string | null;
    milestoneId: string | null;
    subtotalAmount: string;
    taxAmount: string;
    simulatedVatAmount: string;
    amount: string;
    balanceDue: string;
    taxMode: string;
    currency: string;
    status: InvoiceStatus;
    issuedAt: string | null;
    dueDate: string | null;
    voidedAt: string | null;
    voidReason: string | null;
    deletedAt: string | null;
    deletedReason: string | null;
  }>;
  payments: Array<{
    id: string;
    zohoPaymentId: string;
    zohoPaymentNumber: string | null;
    amount: string;
    unallocatedAmount: string;
    currency: string;
    paymentDate: string;
    paymentMode: string | null;
    referenceNumber: string | null;
    status: PaymentStatus;
    voidedAt: string | null;
    allocations: Array<{
      id: string;
      invoiceId: string;
      zohoInvoiceId: string | null;
      zohoInvoiceNumber: string | null;
      allocatedAmount: string;
      allocatedAt: string;
    }>;
  }>;
  integrationEvents: IntegrationEventDto[];
  apiLogs: ApiLogDto[];
}

export interface DashboardRepository {
  loadAllDealGraphs(): Promise<DealGraphInput[]>;
  loadAllPayments(): Promise<Payment[]>;
  loadDealDetailGraph(crmDealId: string): Promise<{
    graph: DealGraphInput;
    outboxEvents: OutboxEvent[];
    integrationEvents: IntegrationEvent[];
    apiLogs: Array<ApiLog & { deal?: { crmDealId: string } | null }>;
  } | null>;
  queryApiLogs(filters: ApiLogQueryFilters): Promise<{
    rows: Array<ApiLog & { deal?: { crmDealId: string } | null }>;
    totalItems: number;
  }>;
  queryIntegrationEvents(filters: IntegrationEventsQueryFilters): Promise<{
    rows: IntegrationEvent[];
    totalItems: number;
  }>;
  findIntegrationEventById(id: string): Promise<IntegrationEvent | null>;
  loadOperatorSummary?: () => Promise<OperatorVisibilitySummary>;
}

function matchesDealOrRelatedIds(
  text: string | null | undefined,
  identifiers: string[]
): boolean {
  if (!text) return false;
  return identifiers.some((id) => id && text.includes(id));
}

export const prismaDashboardRepository: DashboardRepository = {
  async loadAllDealGraphs() {
    const deals = await prisma.deal.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        customer: true,
        salesOrders: { orderBy: { createdAt: 'desc' } },
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });

    const graphs: DealGraphInput[] = [];
    for (const deal of deals) {
      const salesOrderIds = deal.salesOrders.map((s) => s.id);
      const milestoneIds = deal.milestones.map((m) => m.id);
      const invoices =
        salesOrderIds.length > 0 || milestoneIds.length > 0
          ? await prisma.invoice.findMany({
              where: {
                OR: [
                  ...(salesOrderIds.length > 0 ? [{ salesOrderId: { in: salesOrderIds } }] : []),
                  ...(milestoneIds.length > 0 ? [{ milestoneId: { in: milestoneIds } }] : []),
                ],
              },
              include: {
                paymentAllocations: {
                  include: { payment: true },
                },
              },
              orderBy: { createdAt: 'asc' },
            })
          : [];

      graphs.push({ deal, invoices });
    }
    return graphs;
  },

  loadAllPayments() {
    return prisma.payment.findMany({ orderBy: { createdAt: 'desc' } });
  },

  async loadDealDetailGraph(crmDealId) {
    const deal = await prisma.deal.findUnique({
      where: { crmDealId },
      include: {
        customer: true,
        salesOrders: { orderBy: { createdAt: 'desc' } },
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });
    if (!deal) return null;

    const salesOrderIds = deal.salesOrders.map((s) => s.id);
    const milestoneIds = deal.milestones.map((m) => m.id);
    const invoices =
      salesOrderIds.length > 0 || milestoneIds.length > 0
        ? await prisma.invoice.findMany({
            where: {
              OR: [
                ...(salesOrderIds.length > 0 ? [{ salesOrderId: { in: salesOrderIds } }] : []),
                ...(milestoneIds.length > 0 ? [{ milestoneId: { in: milestoneIds } }] : []),
              ],
            },
            include: {
              paymentAllocations: {
                include: { payment: true },
              },
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];

    const relatedEntityIds = Array.from(
      new Set(
        [
          deal.crmDealId,
          deal.id,
          deal.customer.crmCustomerId,
          deal.customer.zohoContactId,
          ...deal.salesOrders.map((s) => s.zohoSalesOrderId),
          ...invoices.map((i) => i.zohoInvoiceId),
          ...invoices.flatMap((i) => i.paymentAllocations.map((a) => a.payment.zohoPaymentId)),
        ].filter((v): v is string => Boolean(v))
      )
    );

    const [recentOutbox, recentEvents, recentLogs] = await Promise.all([
      prisma.outboxEvent.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      prisma.integrationEvent.findMany({
        orderBy: { receivedAt: 'desc' },
        take: 100,
      }),
      prisma.apiLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { deal: { select: { crmDealId: true } } },
      }),
    ]);

    const outboxEvents = recentOutbox.filter(
      (o) =>
        matchesDealOrRelatedIds(o.aggregateId, relatedEntityIds) ||
        matchesDealOrRelatedIds(o.idempotencyKey, relatedEntityIds) ||
        matchesDealOrRelatedIds(JSON.stringify(o.payload), relatedEntityIds)
    );

    const integrationEvents = recentEvents.filter((e) =>
      matchesDealOrRelatedIds(JSON.stringify(e.payload), relatedEntityIds)
    );

    const apiLogs = recentLogs.filter(
      (l) =>
        l.crmDealId === deal.crmDealId ||
        l.dealId === deal.id ||
        matchesDealOrRelatedIds(l.endpoint, relatedEntityIds) ||
        matchesDealOrRelatedIds(l.idempotencyKey, relatedEntityIds) ||
        matchesDealOrRelatedIds(JSON.stringify(l.requestBody), relatedEntityIds)
    );

    return {
      graph: { deal, invoices },
      outboxEvents,
      integrationEvents,
      apiLogs: apiLogs.slice(0, 50),
    };
  },

  async queryApiLogs(filters) {
    const search = filters.search?.trim();
    const dealFilter = filters.deal?.trim();

    const where: Prisma.ApiLogWhereInput = {
      ...(filters.provider ? { provider: filters.provider } : {}),
      ...(filters.status ? { isSuccess: filters.status === 'SUCCESS' } : {}),
      ...(dealFilter
        ? {
            OR: [
              { dealId: dealFilter },
              { crmDealId: { contains: dealFilter, mode: 'insensitive' } },
              { deal: { crmDealId: { contains: dealFilter, mode: 'insensitive' } } },
              { endpoint: { contains: dealFilter, mode: 'insensitive' } },
              { idempotencyKey: { contains: dealFilter, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...(search
        ? {
            OR: [
              { endpoint: { contains: search, mode: 'insensitive' } },
              { correlationId: { contains: search, mode: 'insensitive' } },
              { idempotencyKey: { contains: search, mode: 'insensitive' } },
              { errorMessage: { contains: search, mode: 'insensitive' } },
              { method: { contains: search, mode: 'insensitive' } },
              { crmDealId: { contains: search, mode: 'insensitive' } },
              { deal: { crmDealId: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };

    const [totalItems, rows] = await Promise.all([
      prisma.apiLog.count({ where }),
      prisma.apiLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
        include: { deal: { select: { crmDealId: true } } },
      }),
    ]);

    return { rows, totalItems };
  },

  async queryIntegrationEvents(filters) {
    const where: Prisma.IntegrationEventWhereInput = {
      ...(filters.status ? { status: filters.status } : {}),
    };

    const [totalItems, rows] = await Promise.all([
      prisma.integrationEvent.count({ where }),
      prisma.integrationEvent.findMany({
        where,
        orderBy: { receivedAt: 'desc' },
        skip: (filters.page - 1) * filters.pageSize,
        take: filters.pageSize,
      }),
    ]);

    return { rows, totalItems };
  },

  findIntegrationEventById(id) {
    return prisma.integrationEvent.findUnique({ where: { id } });
  },

  async loadOperatorSummary() {
    const [
      pendingOutboxJobs,
      failedOutboxJobs,
      failedWebhookEvents,
      dealsOnHoldCount,
      ambiguousCustomersCount,
    ] = await Promise.all([
      prisma.outboxEvent.count({
        where: {
          status: { in: [OutboxEventStatus.PENDING, OutboxEventStatus.PROCESSING] },
          eventType: {
            notIn: ['SYSTEM_SCHEDULED_JOBS_TICK_LOCK', 'ZOHO_BOOKS_REVERSE_SYNC_LOCK', 'ZOHO_API_QUOTA_STATE'],
          },
        },
      }),
      prisma.outboxEvent.count({
        where: { status: { in: [OutboxEventStatus.FAILED, OutboxEventStatus.DEAD_LETTER] } },
      }),
      prisma.integrationEvent.count({
        where: { status: IntegrationEventStatus.FAILED },
      }),
      prisma.deal.count({
        where: { integrationStatus: 'ON_HOLD' },
      }),
      prisma.customer.count({
        where: { matchingStatus: 'AMBIGUOUS' },
      }),
    ]);

    return {
      pendingOutboxJobs,
      failedOutboxJobs,
      failedWebhookEvents,
      dealsOnHoldCount,
      ambiguousCustomersCount,
    };
  },
};

export interface DashboardServiceDeps {
  repository: DashboardRepository;
  quotaGuard?: Pick<ZohoQuotaGuard, 'getAllStatuses'>;
  retryWebhookEvent: (
    event: IntegrationEvent,
    correlationId?: string
  ) => Promise<{ outcome: string; correlationId: string }>;
  now?: () => Date;
}

export function createDashboardService(deps: Partial<DashboardServiceDeps> = {}) {
  const repository = deps.repository ?? prismaDashboardRepository;
  const quotaGuard =
    deps.quotaGuard ??
    (env.isTest || deps.repository ? createZohoQuotaGuard({ persistToStore: false }) : zohoQuotaGuard);
  const now = deps.now ?? (() => new Date());
  const retryWebhookEvent =
    deps.retryWebhookEvent ??
    (async (evt: IntegrationEvent, correlationId?: string) => {
      const payload =
        evt.payload && typeof evt.payload === 'object' && !Array.isArray(evt.payload)
          ? (evt.payload as Record<string, unknown>)
          : {};
      const body =
        payload.body && typeof payload.body === 'object' && !Array.isArray(payload.body)
          ? (payload.body as Record<string, unknown>)
          : payload;

      return booksReverseSyncService.handleBooksWebhook({
        headers: {
          ...(evt.externalEventId ? { 'x-zoho-webhook-id': evt.externalEventId } : {}),
        },
        query: {},
        body,
        rawBody: JSON.stringify(body),
        correlationId: correlationId ?? evt.correlationId ?? undefined,
        verifySignature: false,
        idempotencyKeyOverride: evt.idempotencyKey,
        externalEventIdOverride: evt.externalEventId,
      });
    });

  return {
    async getOverview(): Promise<FinanceOverviewResponse> {
      const [graphs, payments, quotaStatus, operatorSummary] = await Promise.all([
        repository.loadAllDealGraphs(),
        repository.loadAllPayments(),
        quotaGuard.getAllStatuses(),
        repository.loadOperatorSummary ? repository.loadOperatorSummary() : Promise.resolve(undefined),
      ]);
      const base = buildFinanceOverview({
        graphs,
        payments,
        asOf: now(),
        configuredTaxMode: env.DEMO_TAX_MODE,
      });
      return {
        ...base,
        quotaStatus,
        ...(operatorSummary ? { operatorSummary } : {}),
      };
    },

    async getDealDetail(crmDealId: string): Promise<DealDetailResponse> {
      const loaded = await repository.loadDealDetailGraph(crmDealId);
      if (!loaded) {
        throw new AppError(`Deal ${crmDealId} was not found`, 404, 'DEAL_NOT_FOUND');
      }

      const { graph, outboxEvents, integrationEvents, apiLogs } = loaded;
      const { deal, invoices } = graph;
      const primarySo = deal.salesOrders.find((s) => Boolean(s.zohoSalesOrderId)) ?? deal.salesOrders[0];
      const metrics = computeDealFinancialMetrics({
        graph: graph as DealFinancialGraph,
        now: now(),
      });

      const paymentsMap = new Map<
        string,
        DealDetailResponse['payments'][number]
      >();
      for (const inv of invoices) {
        for (const alloc of inv.paymentAllocations) {
          const pay = alloc.payment;
          let entry = paymentsMap.get(pay.id);
          if (!entry) {
            entry = {
              id: pay.id,
              zohoPaymentId: pay.zohoPaymentId,
              zohoPaymentNumber: pay.zohoPaymentNumber,
              amount: roundCurrency(toDecimal(pay.amount)).toFixed(2),
              unallocatedAmount: roundCurrency(toDecimal(pay.unallocatedAmount)).toFixed(2),
              currency: pay.currency,
              paymentDate: pay.paymentDate.toISOString().slice(0, 10),
              paymentMode: pay.paymentMode,
              referenceNumber: pay.referenceNumber,
              status: pay.status,
              voidedAt: pay.voidedAt ? pay.voidedAt.toISOString() : null,
              allocations: [],
            };
            paymentsMap.set(pay.id, entry);
          }
          entry.allocations.push({
            id: alloc.id,
            invoiceId: inv.id,
            zohoInvoiceId: inv.zohoInvoiceId,
            zohoInvoiceNumber: inv.zohoInvoiceNumber,
            allocatedAmount: roundCurrency(toDecimal(alloc.allocatedAmount)).toFixed(2),
            allocatedAt: alloc.allocatedAt.toISOString(),
          });
        }
      }

      const combinedEvents = [
        ...integrationEvents.map(serializeIntegrationEvent),
        ...outboxEvents.map(serializeOutboxEvent),
      ].sort(
        (a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
      );

      return {
        deal: {
          id: deal.id,
          crmDealId: deal.crmDealId,
          title: deal.title,
          customerId: deal.customerId,
          customerName: deal.customer.companyName ?? deal.customer.name,
          zohoContactId: deal.customer.zohoContactId,
          zohoSalesOrderId: primarySo?.zohoSalesOrderId ?? null,
          zohoSalesOrderNumber: primarySo?.zohoSalesOrderNumber ?? null,
          taxMode: deal.taxMode,
          currency: deal.currency,
          contractSubtotalAmount: roundCurrency(toDecimal(deal.dealValue)).toFixed(2),
          actualTaxAmount:
            deal.taxMode === 'NATIVE_UAE_VAT'
              ? roundCurrency(toDecimal(deal.vatAmount)).toFixed(2)
              : '0.00',
          simulatedVatAmount:
            deal.taxMode === 'DEMO_SIMULATED_VAT'
              ? roundCurrency(toDecimal(deal.simulatedVatAmount)).toFixed(2)
              : '0.00',
          salesOrderTotal: metrics.salesOrderTotal,
          totalInvoiced: metrics.totalInvoiced,
          totalCollected: metrics.totalCollected,
          unpaidInvoicedAmount: metrics.unpaidInvoicedAmount,
          uninvoicedAmount: metrics.uninvoicedAmount,
          overdueAmount: metrics.overdueAmount,
          outstandingInvoiceCount: metrics.outstandingInvoiceCount,
          invoicedPercentage: metrics.invoicedPercentage,
          collectedPercentage: metrics.collectedPercentage,
          nextDueDate: metrics.nextDueDate,
          integrationStatus: deal.integrationStatus,
          lastError: deal.lastError ? redactErrorMessage(deal.lastError) ?? null : null,
          stage: deal.stage,
          goLiveDate: deal.goLiveDate ? deal.goLiveDate.toISOString().slice(0, 10) : null,
          closedWonAt: deal.closedWonAt ? deal.closedWonAt.toISOString() : null,
        },
        salesOrders: deal.salesOrders.map((so) => ({
          id: so.id,
          zohoSalesOrderId: so.zohoSalesOrderId,
          zohoSalesOrderNumber: so.zohoSalesOrderNumber,
          subtotalAmount: roundCurrency(toDecimal(so.subtotalAmount)).toFixed(2),
          taxAmount:
            so.taxMode === 'NATIVE_UAE_VAT'
              ? roundCurrency(toDecimal(so.taxAmount)).toFixed(2)
              : '0.00',
          simulatedVatAmount:
            so.taxMode === 'DEMO_SIMULATED_VAT'
              ? roundCurrency(toDecimal(so.simulatedVatAmount)).toFixed(2)
              : '0.00',
          totalAmount: roundCurrency(toDecimal(so.totalAmount)).toFixed(2),
          taxMode: so.taxMode,
          currency: so.currency,
          status: so.status,
          syncedAt: so.syncedAt ? so.syncedAt.toISOString() : null,
          lastError: so.lastError ? redactErrorMessage(so.lastError) ?? null : null,
        })),
        milestones: deal.milestones.map((m) => ({
          id: m.id,
          sequenceOrder: m.sequenceOrder,
          milestoneType: m.milestoneType,
          label: m.label,
          percentage: roundCurrency(toDecimal(m.percentage)).toFixed(2),
          subtotalAmount: roundCurrency(toDecimal(m.subtotalAmount)).toFixed(2),
          taxAmount:
            m.taxMode === 'NATIVE_UAE_VAT'
              ? roundCurrency(toDecimal(m.taxAmount)).toFixed(2)
              : '0.00',
          simulatedVatAmount:
            m.taxMode === 'DEMO_SIMULATED_VAT'
              ? roundCurrency(toDecimal(m.simulatedVatAmount)).toFixed(2)
              : '0.00',
          amount: roundCurrency(toDecimal(m.amount)).toFixed(2),
          taxMode: m.taxMode,
          dueDate: m.dueDate ? m.dueDate.toISOString().slice(0, 10) : null,
          triggerStatus: m.triggerStatus,
          invoiceStatus: m.invoiceStatus,
        })),
        invoices: invoices.map((inv) => ({
          id: inv.id,
          zohoInvoiceId: inv.zohoInvoiceId,
          zohoInvoiceNumber: inv.zohoInvoiceNumber,
          milestoneId: inv.milestoneId,
          subtotalAmount: roundCurrency(toDecimal(inv.subtotalAmount)).toFixed(2),
          taxAmount:
            inv.taxMode === 'NATIVE_UAE_VAT'
              ? roundCurrency(toDecimal(inv.taxAmount)).toFixed(2)
              : '0.00',
          simulatedVatAmount:
            inv.taxMode === 'DEMO_SIMULATED_VAT'
              ? roundCurrency(toDecimal(inv.simulatedVatAmount)).toFixed(2)
              : '0.00',
          amount: roundCurrency(toDecimal(inv.amount)).toFixed(2),
          balanceDue: roundCurrency(toDecimal(inv.balanceDue)).toFixed(2),
          taxMode: inv.taxMode,
          currency: inv.currency,
          status: inv.status,
          issuedAt: inv.issuedAt ? inv.issuedAt.toISOString().slice(0, 10) : null,
          dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : null,
          voidedAt: inv.voidedAt ? inv.voidedAt.toISOString() : null,
          voidReason: inv.voidReason,
          deletedAt: inv.deletedAt ? inv.deletedAt.toISOString() : null,
          deletedReason: inv.deletedReason,
        })),
        payments: Array.from(paymentsMap.values()),
        integrationEvents: combinedEvents,
        apiLogs: apiLogs.map(serializeApiLog),
      };
    },

    async getApiLogs(filters: ApiLogQueryFilters): Promise<PaginatedApiLogsResponse> {
      const page = Math.max(1, filters.page);
      const pageSize = Math.min(100, Math.max(1, filters.pageSize));
      const { rows, totalItems } = await repository.queryApiLogs({
        ...filters,
        page,
        pageSize,
      });

      return {
        items: rows.map(serializeApiLog),
        pagination: {
          page,
          pageSize,
          totalItems,
          totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        },
      };
    },

    async getIntegrationEvents(
      filters: IntegrationEventsQueryFilters
    ): Promise<PaginatedIntegrationEventsResponse> {
      const page = Math.max(1, filters.page);
      const pageSize = Math.min(100, Math.max(1, filters.pageSize));
      const { rows, totalItems } = await repository.queryIntegrationEvents({
        ...filters,
        page,
        pageSize,
      });

      return {
        items: rows.map(serializeIntegrationEvent),
        pagination: {
          page,
          pageSize,
          totalItems,
          totalPages: Math.max(1, Math.ceil(totalItems / pageSize)),
        },
      };
    },

    async retryIntegrationEvent(eventId: string, correlationId?: string) {
      const evt = await repository.findIntegrationEventById(eventId);
      if (!evt) {
        throw new AppError(`IntegrationEvent ${eventId} was not found`, 404, 'EVENT_NOT_FOUND');
      }
      if (evt.status !== IntegrationEventStatus.FAILED) {
        throw new AppError(
          `IntegrationEvent ${eventId} has status ${evt.status} and is not eligible for retry`,
          409,
          'EVENT_NOT_RETRYABLE'
        );
      }
      if (evt.attempts >= DEFAULT_MAX_EVENT_RETRY_ATTEMPTS) {
        throw new AppError(
          `IntegrationEvent ${eventId} has reached maximum retry attempts (${DEFAULT_MAX_EVENT_RETRY_ATTEMPTS})`,
          409,
          'EVENT_MAX_RETRIES_EXCEEDED'
        );
      }

      const result = await retryWebhookEvent(evt, correlationId);
      const refreshed = await repository.findIntegrationEventById(eventId);

      return {
        retried: true,
        eventId: evt.id,
        outcome: result.outcome,
        correlationId: result.correlationId,
        event: refreshed ? serializeIntegrationEvent(refreshed) : serializeIntegrationEvent(evt),
      };
    },
  };
}

export const dashboardService = createDashboardService();
