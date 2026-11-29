import { frontendEnv } from './env';

export interface HealthResponse {
  status: string;
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface FinanceSummaryResponse {
  configuredTaxMode: 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';
  currency: string;
  totals: {
    contractSubtotalAmount: string;
    actualTaxAmount: string;
    simulatedVatAmount: string;
    grossTotalAmount: string;
  };
  containsSimulatedTaxCharges: boolean;
  disclosure: string | null;
  deals: Array<{
    crmDealId: string;
    title: string;
    taxMode: 'NATIVE_UAE_VAT' | 'DEMO_SIMULATED_VAT';
    currency: string;
    contractSubtotalAmount: string;
    actualTaxAmount: string;
    simulatedVatAmount: string;
    grossTotalAmount: string;
    integrationStatus: string;
    zohoSalesOrderId: string | null;
    milestones: Array<{
      sequenceOrder: number;
      milestoneType: string;
      percentage: string;
      contractSubtotalAmount: string;
      actualTaxAmount: string;
      simulatedVatAmount: string;
      grossAmount: string;
      dueDate: string | null;
    }>;
  }>;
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

export interface CustomerCollectionsAgingRow {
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
  current: string;
  days1To30: string;
  days31To60: string;
  days61To90: string;
  days90Plus: string;
  totalOutstanding: string;
  totalOverdue: string;
  invoices: Array<{
    invoiceId: string;
    zohoInvoiceId: string | null;
    zohoInvoiceNumber: string | null;
    zohoSalesOrderId: string | null;
    zohoSalesOrderNumber: string | null;
    crmDealId: string;
    dealTitle: string;
    status: string;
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
  totals: {
    current: string;
    days1To30: string;
    days31To60: string;
    days61To90: string;
    days90Plus: string;
    totalOutstanding: string;
    totalOverdue: string;
  };
  customers: CustomerCollectionsAgingRow[];
}

export interface QuotaCircuitState {
  provider: 'CRM' | 'ZOHO_BOOKS';
  isPaused: boolean;
  reason: string | null;
  pausedAt: string | null;
  resetAt: string | null;
  consecutiveRateLimits: number;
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
  invoiceStatusSummary: Array<{ status: string; count: number; amount: string }>;
  paymentStatusSummary: Array<{ status: string; count: number; amount: string }>;
  deals: OverviewDealRow[];
  collectionsAging: CollectionsAgingReport;
  quotaStatus?: QuotaCircuitState[];
  operatorSummary?: OperatorVisibilitySummary;
}

export interface ApiLogDto {
  id: string;
  provider: 'CRM' | 'ZOHO_BOOKS';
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

export interface PaginatedResponse<T> {
  items: T[];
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
    status: string;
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
    status: string;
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

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string; code?: string } };
    if (body?.error?.message) {
      return body.error.code ? `${body.error.code}: ${body.error.message}` : body.error.message;
    }
  } catch {
    // Ignore non-JSON error body
  }
  return `${fallback} (HTTP ${response.status})`;
}

export async function fetchBackendHealth(): Promise<HealthResponse> {
  const response = await fetch(`${frontendEnv.apiBaseUrl}/health`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Health check failed'));
  }
  return (await response.json()) as HealthResponse;
}

export async function fetchFinanceSummary(): Promise<FinanceSummaryResponse> {
  const response = await fetch(`${frontendEnv.apiBaseUrl}/api/finance/summary`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Finance summary request failed'));
  }
  return (await response.json()) as FinanceSummaryResponse;
}

export async function fetchFinanceOverview(): Promise<FinanceOverviewResponse> {
  const response = await fetch(`${frontendEnv.apiBaseUrl}/api/finance/overview`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Finance overview request failed'));
  }
  return (await response.json()) as FinanceOverviewResponse;
}

export async function fetchDealDetail(crmDealId: string): Promise<DealDetailResponse> {
  const response = await fetch(
    `${frontendEnv.apiBaseUrl}/api/finance/deals/${encodeURIComponent(crmDealId)}`
  );
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Deal detail request failed'));
  }
  return (await response.json()) as DealDetailResponse;
}

export async function fetchApiLogs(params: {
  page?: number;
  pageSize?: number;
  provider?: string;
  status?: string;
  deal?: string;
  search?: string;
}): Promise<PaginatedResponse<ApiLogDto>> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('pageSize', String(params.pageSize));
  if (params.provider && params.provider !== 'ALL') query.set('provider', params.provider);
  if (params.status && params.status !== 'ALL') query.set('status', params.status);
  if (params.deal?.trim()) query.set('deal', params.deal.trim());
  if (params.search?.trim()) query.set('search', params.search.trim());

  const response = await fetch(`${frontendEnv.apiBaseUrl}/api/finance/logs?${query.toString()}`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'API logs request failed'));
  }
  return (await response.json()) as PaginatedResponse<ApiLogDto>;
}

export async function fetchIntegrationEvents(params: {
  page?: number;
  pageSize?: number;
  status?: string;
}): Promise<PaginatedResponse<IntegrationEventDto>> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('pageSize', String(params.pageSize));
  if (params.status && params.status !== 'ALL') query.set('status', params.status);

  const response = await fetch(`${frontendEnv.apiBaseUrl}/api/finance/events?${query.toString()}`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Integration events request failed'));
  }
  return (await response.json()) as PaginatedResponse<IntegrationEventDto>;
}

export async function retryIntegrationEvent(
  eventId: string,
  operatorApiKey: string
): Promise<{
  retried: boolean;
  eventId: string;
  outcome: string;
  correlationId: string;
  event: IntegrationEventDto;
}> {
  const response = await fetch(
    `${frontendEnv.apiBaseUrl}/api/finance/events/${encodeURIComponent(eventId)}/retry`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(operatorApiKey.trim()
          ? { Authorization: `Bearer ${operatorApiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({}),
    }
  );
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Event retry failed'));
  }
  return (await response.json()) as {
    retried: boolean;
    eventId: string;
    outcome: string;
    correlationId: string;
    event: IntegrationEventDto;
  };
}

export async function resolveDealHold(
  crmDealId: string,
  action: 'APPROVE_CONTINUATION' | 'CANCEL_FUTURE_MILESTONES',
  operatorApiKey: string,
  notes?: string
): Promise<{
  crmDealId: string;
  action: string;
  integrationStatus: string;
  restoredOutboxJobs: number;
  skippedMilestones: number;
}> {
  const response = await fetch(
    `${frontendEnv.apiBaseUrl}/api/finance/deals/${encodeURIComponent(crmDealId)}/resolve-hold`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(operatorApiKey.trim()
          ? { Authorization: `Bearer ${operatorApiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({ action, ...(notes ? { notes } : {}) }),
    }
  );
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Deal hold resolution failed'));
  }
  return (await response.json()) as {
    crmDealId: string;
    action: string;
    integrationStatus: string;
    restoredOutboxJobs: number;
    skippedMilestones: number;
  };
}

export interface AmbiguousCustomerDto {
  customerId: string;
  crmAccountId: string | null;
  name: string;
  matchingStatus: string;
  matchFailureReason: string | null;
  candidates: Array<{
    candidateZohoContactId: string;
    candidateName: string;
    matchScore: string;
    matchReason: string;
    status: string;
  }>;
}

export async function fetchAmbiguousCustomers(): Promise<{ items: AmbiguousCustomerDto[] }> {
  const response = await fetch(`${frontendEnv.apiBaseUrl}/api/finance/customers/ambiguous`);
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Failed to load ambiguous customers'));
  }
  return (await response.json()) as { items: AmbiguousCustomerDto[] };
}

export async function resolveCustomerMatch(
  crmAccountId: string,
  candidateZohoContactId: string,
  operatorApiKey: string
): Promise<{
  outcome: string;
  crmAccountId: string;
  zohoContactId: string;
  matchingStatus: string;
}> {
  const response = await fetch(
    `${frontendEnv.apiBaseUrl}/api/finance/customers/${encodeURIComponent(crmAccountId)}/resolve-match`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(operatorApiKey.trim()
          ? { Authorization: `Bearer ${operatorApiKey.trim()}` }
          : {}),
      },
      body: JSON.stringify({ candidateZohoContactId }),
    }
  );
  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, 'Customer match resolution failed'));
  }
  return (await response.json()) as {
    outcome: string;
    crmAccountId: string;
    zohoContactId: string;
    matchingStatus: string;
  };
}
