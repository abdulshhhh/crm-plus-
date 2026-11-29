import { OAuthProvider } from '@prisma/client';
import { type ApiLogWriter } from '../../lib/apiLogWriter';
import {
  createZohoHttpClient,
  ZohoApiRequestError,
  type TokenProvider,
  type ZohoGetResponse,
} from '../../lib/zohoHttpClient';
import { AppError } from '../../middleware/errorHandler';
import { oauthTokenService } from '../oauth/oauthTokenService';

export function isBooksNotFoundError(error: unknown): boolean {
  if (!(error instanceof ZohoApiRequestError)) return false;
  if (error.httpStatus === 404) return true;
  return /\b(1002|does not exist|not found)\b/i.test(error.message);
}

export interface BooksRecordSummary {
  id: string;
}

export interface BooksContactDiscoveryRecord {
  contactId: string;
  contactName: string;
  companyName: string | null;
  contactType: string | null;
  status: string | null;
  currencyCode: string | null;
  taxId: string | null;
  hasTaxId: boolean;
}

export interface BooksContactDetailRecord extends BooksContactDiscoveryRecord {
  organizationId: string;
  primaryContactName: string | null;
  primaryContactHasEmail: boolean;
  primaryContactHasPhone: boolean;
  contactPersonsCount: number;
}

export interface BooksContactPersonPayload {
  first_name?: string;
  last_name: string;
  email?: string;
  phone?: string;
  is_primary_contact: boolean;
}

export interface BooksBillingAddressPayload {
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
}

export interface CreateBooksCustomerPayload {
  contact_name: string;
  company_name?: string;
  contact_type: 'customer';
  currency_code: string;
  website?: string;
  billing_address?: BooksBillingAddressPayload;
  tax_reg_no?: string;
  notes?: string;
  contact_persons?: BooksContactPersonPayload[];
}

export interface BooksItemDiscoveryRecord {
  itemId: string;
  name: string;
  sku: string | null;
  itemType: string | null;
  productType: string | null;
  rate: number | string | null;
  taxName: string | null;
  taxPercentage: number | null;
  status: string | null;
}

export interface BooksItemDetailRecord extends BooksItemDiscoveryRecord {
  taxId: string | null;
  accountName: string | null;
  description: string | null;
}

export interface CreateBooksItemPayload {
  name: string;
  sku: string;
  rate: number;
  product_type?: 'service' | 'goods';
  item_type?: 'sales' | 'sales_and_purchases';
  description?: string;
}

export interface BooksTaxRecord {
  taxId: string;
  taxName: string;
  taxPercentage: number;
  taxType: string | null;
  isActive: boolean;
  isValueAdded: boolean;
  taxAuthorityName: string | null;
}

export interface BooksTaxConfigSummary {
  organizationId: string;
  isTaxEnabled: boolean;
  isTaxRegistered: boolean;
  taxes: BooksTaxRecord[];
}

export interface BooksSalesOrderCustomFieldMeta {
  apiName: string;
  label: string;
  dataType: string;
  isCustomField: boolean;
  isActive: boolean;
}

export interface BooksSalesOrderLineItemRecord {
  lineItemId: string | null;
  itemId: string;
  name: string | null;
  quantity: number | string | null;
  rate: number | string | null;
  itemTotal: number | string | null;
  taxId: string | null;
  taxName: string | null;
  taxPercentage: number | null;
}

export interface BooksSalesOrderRecord {
  salesOrderId: string;
  salesOrderNumber: string | null;
  referenceNumber: string | null;
  customerId: string;
  customerName: string | null;
  date: string | null;
  shipmentDate: string | null;
  status: string | null;
  currencyCode: string | null;
  subTotal: number | string | null;
  taxTotal: number | string | null;
  total: number | string | null;
  notes: string | null;
  lineItems: BooksSalesOrderLineItemRecord[];
  customFields: Array<{ apiName: string | null; label: string | null; value: unknown }>;
}

export interface CreateBooksSalesOrderPayload {
  customer_id: string;
  reference_number?: string;
  date?: string;
  shipment_date?: string;
  notes?: string;
  terms?: string;
  line_items: Array<{
    item_id?: string;
    name?: string;
    description?: string;
    product_type?: 'service' | 'goods';
    rate: number;
    quantity: number;
    tax_id?: string;
  }>;
  custom_fields?: Array<{ api_name: string; value: string }>;
}

export interface BooksInvoiceLineItemRecord {
  lineItemId: string | null;
  itemId: string;
  salesOrderItemId: string | null;
  name: string | null;
  quantity: number | string | null;
  rate: number | string | null;
  itemTotal: number | string | null;
  taxId: string | null;
  taxName: string | null;
  taxPercentage: number | null;
}

export interface BooksInvoiceLinkedPaymentRecord {
  paymentId: string;
  paymentNumber: string | null;
  amount: number | string | null;
  date: string | null;
  paymentMode: string | null;
  referenceNumber: string | null;
}

export interface BooksInvoiceRecord {
  invoiceId: string;
  invoiceNumber: string | null;
  referenceNumber: string | null;
  salesOrderId: string | null;
  customerId: string;
  customerName: string | null;
  date: string | null;
  dueDate: string | null;
  status: string | null;
  currencyCode: string | null;
  subTotal: number | string | null;
  taxTotal: number | string | null;
  total: number | string | null;
  balance: number | string | null;
  lastModifiedTime: string | null;
  notes: string | null;
  terms: string | null;
  lineItems: BooksInvoiceLineItemRecord[];
  payments: BooksInvoiceLinkedPaymentRecord[];
}

export interface CreateBooksInvoicePayload {
  customer_id: string;
  salesorder_id?: string;
  reference_number?: string;
  date?: string;
  due_date?: string;
  notes?: string;
  terms?: string;
  line_items: Array<{
    salesorder_item_id?: string;
    item_id?: string;
    name?: string;
    description?: string;
    product_type?: 'service' | 'goods';
    rate: number;
    quantity: number;
    tax_id?: string;
  }>;
}

export const SIMULATED_NON_TAX_LINE_NAME = 'demo-only vat simulation (not a tax)';

export function isSimulatedNonTaxLineItem(li: {
  item_id?: string;
  name?: string;
  product_type?: string;
  tax_id?: string;
}): boolean {
  return (
    !li.tax_id &&
    !li.item_id &&
    li.product_type === 'service' &&
    (li.name ?? '').trim().toLowerCase() === SIMULATED_NON_TAX_LINE_NAME
  );
}

interface BooksListPayload {
  code?: number;
  message?: string;
  contacts?: Array<Record<string, unknown>>;
  contact?: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
  item?: Record<string, unknown>;
  taxes?: Array<Record<string, unknown>>;
  tax_settings_preferences?: Record<string, unknown>;
  organization?: Record<string, unknown>;
  fields?: Array<Record<string, unknown>>;
  salesorders?: Array<Record<string, unknown>>;
  salesorder?: Record<string, unknown>;
  invoices?: Array<Record<string, unknown>>;
  invoice?: Record<string, unknown>;
  customer_payments?: Array<Record<string, unknown>>;
  customerpayments?: Array<Record<string, unknown>>;
  payment?: Record<string, unknown>;
  customerpayment?: Record<string, unknown>;
  page_context?: { has_more_page?: boolean };
}

export interface BooksPaymentInvoiceAllocationRecord {
  invoiceId: string;
  invoiceNumber: string | null;
  amountApplied: number | string | null;
  balanceAmount: number | string | null;
}

export interface BooksCustomerPaymentRecord {
  paymentId: string;
  paymentNumber: string | null;
  customerId: string;
  customerName: string | null;
  paymentMode: string | null;
  status: string | null;
  amount: number | string | null;
  unusedAmount: number | string | null;
  date: string | null;
  referenceNumber: string | null;
  description: string | null;
  currencyCode: string | null;
  lastModifiedTime: string | null;
  invoices: BooksPaymentInvoiceAllocationRecord[];
}

export interface CreateBooksCustomerPaymentPayload {
  customer_id: string;
  payment_mode: 'others' | 'banktransfer' | 'cash' | 'check' | 'creditcard' | 'bankremittance' | 'autotransaction';
  amount: number;
  date: string;
  reference_number?: string;
  description?: string;
  account_id?: string;
  invoices: Array<{
    invoice_id: string;
    amount_applied: number;
  }>;
}

function mapBooksCustomerPayment(entry: Record<string, unknown>): BooksCustomerPaymentRecord {
  const rawInvoices = Array.isArray(entry.invoices)
    ? (entry.invoices as Array<Record<string, unknown>>)
    : [];

  return {
    paymentId: String(entry.payment_id ?? ''),
    paymentNumber: entry.payment_number ? String(entry.payment_number) : null,
    customerId: String(entry.customer_id ?? ''),
    customerName: entry.customer_name ? String(entry.customer_name) : null,
    paymentMode: entry.payment_mode ? String(entry.payment_mode) : null,
    status: entry.status ? String(entry.status) : null,
    amount:
      typeof entry.amount === 'number' || typeof entry.amount === 'string'
        ? entry.amount
        : null,
    unusedAmount:
      typeof entry.unused_amount === 'number' || typeof entry.unused_amount === 'string'
        ? entry.unused_amount
        : null,
    date: entry.date ? String(entry.date) : null,
    referenceNumber: entry.reference_number ? String(entry.reference_number) : null,
    description: entry.description ? String(entry.description) : null,
    currencyCode: entry.currency_code ? String(entry.currency_code) : null,
    lastModifiedTime: entry.last_modified_time
      ? String(entry.last_modified_time)
      : entry.updated_time
        ? String(entry.updated_time)
        : null,
    invoices: rawInvoices.map((inv) => ({
      invoiceId: String(inv.invoice_id ?? ''),
      invoiceNumber: inv.invoice_number ? String(inv.invoice_number) : null,
      amountApplied:
        typeof inv.amount_applied === 'number' || typeof inv.amount_applied === 'string'
          ? inv.amount_applied
          : typeof inv.applied_amount === 'number' || typeof inv.applied_amount === 'string'
            ? inv.applied_amount
            : null,
      balanceAmount:
        typeof inv.balance === 'number' || typeof inv.balance === 'string'
          ? inv.balance
          : typeof inv.balance_amount === 'number' || typeof inv.balance_amount === 'string'
            ? inv.balance_amount
            : null,
    })),
  };
}

function mapBooksInvoice(entry: Record<string, unknown>): BooksInvoiceRecord {
  const rawLineItems = Array.isArray(entry.line_items)
    ? (entry.line_items as Array<Record<string, unknown>>)
    : [];
  const rawPayments = Array.isArray(entry.payments)
    ? (entry.payments as Array<Record<string, unknown>>)
    : [];

  return {
    invoiceId: String(entry.invoice_id ?? ''),
    invoiceNumber: entry.invoice_number ? String(entry.invoice_number) : null,
    referenceNumber: entry.reference_number ? String(entry.reference_number) : null,
    salesOrderId: entry.salesorder_id ? String(entry.salesorder_id) : null,
    customerId: String(entry.customer_id ?? ''),
    customerName: entry.customer_name ? String(entry.customer_name) : null,
    date: entry.date ? String(entry.date) : null,
    dueDate: entry.due_date ? String(entry.due_date) : null,
    status: entry.status ? String(entry.status) : null,
    currencyCode: entry.currency_code ? String(entry.currency_code) : null,
    subTotal:
      typeof entry.sub_total === 'number' || typeof entry.sub_total === 'string'
        ? entry.sub_total
        : null,
    taxTotal:
      typeof entry.tax_total === 'number' || typeof entry.tax_total === 'string'
        ? entry.tax_total
        : null,
    total:
      typeof entry.total === 'number' || typeof entry.total === 'string'
        ? entry.total
        : null,
    balance:
      typeof entry.balance === 'number' || typeof entry.balance === 'string'
        ? entry.balance
        : null,
    lastModifiedTime: entry.last_modified_time
      ? String(entry.last_modified_time)
      : entry.updated_time
        ? String(entry.updated_time)
        : null,
    notes: entry.notes ? String(entry.notes) : null,
    terms: entry.terms ? String(entry.terms) : null,
    lineItems: rawLineItems.map((li) => ({
      lineItemId: li.line_item_id ? String(li.line_item_id) : null,
      itemId: String(li.item_id ?? ''),
      salesOrderItemId: li.salesorder_item_id ? String(li.salesorder_item_id) : null,
      name: li.name ? String(li.name) : null,
      quantity:
        typeof li.quantity === 'number' || typeof li.quantity === 'string' ? li.quantity : null,
      rate: typeof li.rate === 'number' || typeof li.rate === 'string' ? li.rate : null,
      itemTotal:
        typeof li.item_total === 'number' || typeof li.item_total === 'string'
          ? li.item_total
          : null,
      taxId: li.tax_id ? String(li.tax_id) : null,
      taxName: li.tax_name ? String(li.tax_name) : null,
      taxPercentage: typeof li.tax_percentage === 'number' ? li.tax_percentage : null,
    })),
    payments: rawPayments.map((pay) => ({
      paymentId: String(pay.payment_id ?? ''),
      paymentNumber: pay.payment_number ? String(pay.payment_number) : null,
      amount:
        typeof pay.amount === 'number' || typeof pay.amount === 'string'
          ? pay.amount
          : typeof pay.amount_applied === 'number' || typeof pay.amount_applied === 'string'
            ? pay.amount_applied
            : null,
      date: pay.date ? String(pay.date) : null,
      paymentMode: pay.payment_mode ? String(pay.payment_mode) : null,
      referenceNumber: pay.reference_number ? String(pay.reference_number) : null,
    })),
  };
}

function mapBooksSalesOrder(entry: Record<string, unknown>): BooksSalesOrderRecord {
  const rawLineItems = Array.isArray(entry.line_items)
    ? (entry.line_items as Array<Record<string, unknown>>)
    : [];
  const rawCustomFields = Array.isArray(entry.custom_fields)
    ? (entry.custom_fields as Array<Record<string, unknown>>)
    : [];

  return {
    salesOrderId: String(entry.salesorder_id ?? ''),
    salesOrderNumber: entry.salesorder_number ? String(entry.salesorder_number) : null,
    referenceNumber: entry.reference_number ? String(entry.reference_number) : null,
    customerId: String(entry.customer_id ?? ''),
    customerName: entry.customer_name ? String(entry.customer_name) : null,
    date: entry.date ? String(entry.date) : null,
    shipmentDate: entry.shipment_date ? String(entry.shipment_date) : null,
    status: entry.status ? String(entry.status) : null,
    currencyCode: entry.currency_code ? String(entry.currency_code) : null,
    subTotal:
      typeof entry.sub_total === 'number' || typeof entry.sub_total === 'string'
        ? entry.sub_total
        : null,
    taxTotal:
      typeof entry.tax_total === 'number' || typeof entry.tax_total === 'string'
        ? entry.tax_total
        : null,
    total:
      typeof entry.total === 'number' || typeof entry.total === 'string'
        ? entry.total
        : null,
    notes: entry.notes ? String(entry.notes) : null,
    lineItems: rawLineItems.map((li) => ({
      lineItemId: li.line_item_id ? String(li.line_item_id) : null,
      itemId: String(li.item_id ?? ''),
      name: li.name ? String(li.name) : null,
      quantity:
        typeof li.quantity === 'number' || typeof li.quantity === 'string' ? li.quantity : null,
      rate: typeof li.rate === 'number' || typeof li.rate === 'string' ? li.rate : null,
      itemTotal:
        typeof li.item_total === 'number' || typeof li.item_total === 'string'
          ? li.item_total
          : null,
      taxId: li.tax_id ? String(li.tax_id) : null,
      taxName: li.tax_name ? String(li.tax_name) : null,
      taxPercentage: typeof li.tax_percentage === 'number' ? li.tax_percentage : null,
    })),
    customFields: rawCustomFields.map((cf) => ({
      apiName: cf.api_name ? String(cf.api_name) : null,
      label: cf.label ? String(cf.label) : null,
      value: cf.value ?? null,
    })),
  };
}

function mapBooksContact(entry: Record<string, unknown>): BooksContactDiscoveryRecord {
  const rawTax =
    entry.tax_reg_no ?? entry.trn ?? entry.tax_id ?? entry.gst_no ?? null;
  const taxId = rawTax ? String(rawTax).trim() : null;

  return {
    contactId: String(entry.contact_id ?? ''),
    contactName: String(entry.contact_name ?? ''),
    companyName: entry.company_name ? String(entry.company_name) : null,
    contactType: entry.contact_type ? String(entry.contact_type) : null,
    status: entry.status ? String(entry.status) : null,
    currencyCode: entry.currency_code ? String(entry.currency_code) : null,
    taxId: taxId && taxId !== '' ? taxId : null,
    hasTaxId: Boolean(taxId && taxId !== ''),
  };
}

export function createBooksClient(deps: {
  tokenProvider?: TokenProvider;
  fetchImpl?: typeof fetch;
  apiLogWriter?: ApiLogWriter;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
} = {}) {
  const tokenProvider = deps.tokenProvider ?? oauthTokenService;
  const http = createZohoHttpClient({
    tokenProvider,
    fetchImpl: deps.fetchImpl,
    apiLogWriter: deps.apiLogWriter,
    sleep: deps.sleep,
    defaultTimeoutMs: deps.timeoutMs,
  });

  async function resolveOrganizationId(correlationId?: string): Promise<string> {
    const tokenInfo = await tokenProvider.getValidAccessToken(OAuthProvider.ZOHO_BOOKS, {
      correlationId,
    });
    if (!tokenInfo.organizationId) {
      throw new AppError(
        'Zoho Books organization ID is not configured on the active OAuth connection',
        503,
        'ZOHO_BOOKS_ORG_MISSING'
      );
    }
    return tokenInfo.organizationId;
  }

  async function fetchBooksCollection<T>(
    resource: 'contacts' | 'items',
    mapRecord: (raw: Record<string, unknown>) => T,
    options: {
      perPage?: number;
      page?: number;
      extraQuery?: Record<string, string | number | undefined>;
      correlationId?: string;
    } = {}
  ): Promise<ZohoGetResponse<T[]>> {
    const perPage = options.perPage ?? 5;
    const organizationId = await resolveOrganizationId(options.correlationId);

    return http.get<T[]>({
      provider: OAuthProvider.ZOHO_BOOKS,
      path: `/${resource}`,
      query: {
        organization_id: organizationId,
        per_page: perPage,
        page: options.page,
        ...options.extraQuery,
      },
      correlationId: options.correlationId,
      validateAndSummarize: (httpStatus, rawPayload) => {
        const endpoint = `/books/v3/${resource}?organization_id=${organizationId}&per_page=${perPage}`;

        if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
          throw new ZohoApiRequestError(
            `Invalid Zoho Books ${resource} response structure`,
            502,
            'ZOHO_BOOKS_INVALID_SCHEMA',
            { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
          );
        }

        const payload = rawPayload as BooksListPayload;
        if (payload.code !== 0) {
          throw new ZohoApiRequestError(
            `Zoho Books returned error payload: ${payload.message ?? String(payload.code ?? 'unknown')}`,
            502,
            'ZOHO_BOOKS_PROVIDER_ERROR',
            { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
          );
        }

        const rawItems = payload[resource];
        if (!Array.isArray(rawItems)) {
          throw new ZohoApiRequestError(
            `Zoho Books response missing expected ${resource} array`,
            502,
            'ZOHO_BOOKS_INVALID_SCHEMA',
            { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
          );
        }

        const records = rawItems.map(mapRecord);

        return {
          data: records,
          recordCount: records.length,
          logSummary: {
            providerCode: payload.code,
            providerMessage: payload.message ?? 'success',
            recordCount: records.length,
            hasMorePage: payload.page_context?.has_more_page ?? false,
          },
        };
      },
    });
  }

  return {
    getOrganizationId(correlationId?: string): Promise<string> {
      return resolveOrganizationId(correlationId);
    },

    listContactsSample(options: { perPage?: number; correlationId?: string } = {}) {
      return fetchBooksCollection<BooksRecordSummary>(
        'contacts',
        (entry) => ({ id: String(entry.contact_id ?? '') }),
        options
      );
    },

    listItemsSample(options: { perPage?: number; correlationId?: string } = {}) {
      return fetchBooksCollection<BooksRecordSummary>(
        'items',
        (entry) => ({ id: String(entry.item_id ?? '') }),
        options
      );
    },

    /**
     * Read-only Books Contacts listing returning non-PII matching fields only.
     */
    listContactsForDiscovery(options: { perPage?: number; correlationId?: string } = {}) {
      return fetchBooksCollection<BooksContactDiscoveryRecord>(
        'contacts',
        mapBooksContact,
        { perPage: options.perPage ?? 50, correlationId: options.correlationId }
      );
    },

    /**
     * Searches Zoho Books Contacts by optional search text / contact name / email (read-only).
     */
    searchContacts(
      filters: {
        searchText?: string;
        contactName?: string;
        companyName?: string;
        email?: string;
        contactType?: 'customer';
        perPage?: number;
        page?: number;
      } = {},
      options: { correlationId?: string } = {}
    ) {
      return fetchBooksCollection<BooksContactDiscoveryRecord>(
        'contacts',
        mapBooksContact,
        {
          perPage: filters.perPage ?? 200,
          page: filters.page,
          correlationId: options.correlationId,
          extraQuery: {
            ...(filters.contactType ? { contact_type: filters.contactType } : {}),
            ...(filters.searchText ? { search_text: filters.searchText } : {}),
            ...(filters.contactName ? { contact_name: filters.contactName } : {}),
            ...(filters.companyName ? { company_name: filters.companyName } : {}),
            ...(filters.email ? { email: filters.email } : {}),
          },
        }
      );
    },

    /**
     * Fetches a single Zoho Books Contact by ID (read-only).
     */
    async getContactById(
      contactId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksContactDetailRecord | null>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.get<BooksContactDetailRecord | null>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: `/contacts/${encodeURIComponent(contactId)}`,
        query: { organization_id: organizationId },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/contacts/${contactId}?organization_id=${organizationId}`;

          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books contact detail response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.contact) {
            throw new ZohoApiRequestError(
              `Zoho Books contact lookup failed: ${payload.message ?? String(payload.code ?? 'missing contact')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const base = mapBooksContact(payload.contact);
          const rawPersons = Array.isArray(payload.contact.contact_persons)
            ? (payload.contact.contact_persons as Array<Record<string, unknown>>)
            : [];
          const primaryPerson =
            rawPersons.find((p) => p.is_primary_contact === true) ?? rawPersons[0] ?? null;
          const primaryContactName = primaryPerson
            ? [primaryPerson.first_name, primaryPerson.last_name]
                .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
                .map((v) => v.trim())
                .join(' ') || null
            : null;

          const contact: BooksContactDetailRecord = {
            ...base,
            organizationId,
            primaryContactName,
            primaryContactHasEmail: Boolean(
              primaryPerson && typeof primaryPerson.email === 'string' && primaryPerson.email.trim() !== ''
            ),
            primaryContactHasPhone: Boolean(
              primaryPerson &&
                ((typeof primaryPerson.phone === 'string' && primaryPerson.phone.trim() !== '') ||
                  (typeof primaryPerson.mobile === 'string' && primaryPerson.mobile.trim() !== ''))
            ),
            contactPersonsCount: rawPersons.length,
          };

          return {
            data: contact,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              contactId: contact.contactId,
              status: contact.status,
              primaryContactName: contact.primaryContactName,
              contactPersonsCount: contact.contactPersonsCount,
            },
          };
        },
      });
    },

    /**
     * Creates a Zoho Books customer contact. Never retries blindly on timeout.
     */
    async createCustomerContact(
      customerPayload: CreateBooksCustomerPayload,
      options: { correlationId?: string; idempotencyKey?: string; timeoutMs?: number } = {}
    ): Promise<ZohoGetResponse<BooksContactDiscoveryRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<BooksContactDiscoveryRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/contacts',
        query: { organization_id: organizationId },
        body: customerPayload,
        timeoutMs: options.timeoutMs,
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'contacts',
          contactType: customerPayload.contact_type,
          currencyCode: customerPayload.currency_code,
          hasBillingAddress: Boolean(customerPayload.billing_address),
          hasTaxId: Boolean(customerPayload.tax_reg_no),
          contactPersonsCount: customerPayload.contact_persons?.length ?? 0,
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/contacts?organization_id=${organizationId}`;

          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books create contact response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.contact) {
            throw new ZohoApiRequestError(
              `Zoho Books create contact failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const contact = mapBooksContact(payload.contact);
          return {
            data: contact,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              createdContactId: contact.contactId,
              status: contact.status,
            },
          };
        },
      });
    },

    /**
     * Read-only Books Items listing returning item IDs, names, types, and sales rates.
     */
    listItemsForDiscovery(options: { perPage?: number; correlationId?: string } = {}) {
      return fetchBooksCollection<BooksItemDiscoveryRecord>(
        'items',
        (entry) => ({
          itemId: String(entry.item_id ?? ''),
          name: String(entry.name ?? ''),
          sku: entry.sku ? String(entry.sku) : null,
          itemType: entry.item_type ? String(entry.item_type) : null,
          productType: entry.product_type ? String(entry.product_type) : null,
          rate:
            typeof entry.rate === 'number' || typeof entry.rate === 'string' ? entry.rate : null,
          taxName: entry.tax_name ? String(entry.tax_name) : null,
          taxPercentage:
            typeof entry.tax_percentage === 'number' ? entry.tax_percentage : null,
          status: entry.status ? String(entry.status) : null,
        }),
        { perPage: options.perPage ?? 50, correlationId: options.correlationId }
      );
    },

    /**
     * Read-only Books Item lookup by ID returning non-sensitive catalog details.
     */
    async getItemById(
      itemId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksItemDetailRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.get<BooksItemDetailRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: `/items/${encodeURIComponent(itemId)}`,
        query: { organization_id: organizationId },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/items/${itemId}?organization_id=${organizationId}`;

          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books item detail response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.item) {
            throw new ZohoApiRequestError(
              `Zoho Books item lookup failed: ${payload.message ?? String(payload.code ?? 'missing item')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const entry = payload.item;
          const record: BooksItemDetailRecord = {
            itemId: String(entry.item_id ?? itemId),
            name: String(entry.name ?? ''),
            sku: entry.sku ? String(entry.sku) : null,
            itemType: entry.item_type ? String(entry.item_type) : null,
            productType: entry.product_type ? String(entry.product_type) : null,
            rate:
              typeof entry.rate === 'number' || typeof entry.rate === 'string' ? entry.rate : null,
            taxId: entry.tax_id ? String(entry.tax_id) : null,
            taxName: entry.tax_name ? String(entry.tax_name) : null,
            taxPercentage:
              typeof entry.tax_percentage === 'number' ? entry.tax_percentage : null,
            status: entry.status ? String(entry.status) : null,
            accountName: entry.account_name ? String(entry.account_name) : null,
            description: entry.description ? String(entry.description) : null,
          };

          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              providerMessage: payload.message ?? 'success',
              itemId: record.itemId,
              itemStatus: record.status,
            },
          };
        },
      });
    },

    /**
     * Creates a Zoho Books Item (service SKU) when an explicit catalog fixture is required.
     */
    async createItem(
      itemPayload: CreateBooksItemPayload,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<BooksItemDetailRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<BooksItemDetailRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/items',
        query: { organization_id: organizationId },
        body: {
          name: itemPayload.name,
          sku: itemPayload.sku,
          rate: itemPayload.rate,
          product_type: itemPayload.product_type ?? 'service',
          item_type: itemPayload.item_type ?? 'sales',
          ...(itemPayload.description ? { description: itemPayload.description } : {}),
        },
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'items',
          sku: itemPayload.sku,
          name: itemPayload.name,
          rate: itemPayload.rate,
          productType: itemPayload.product_type ?? 'service',
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/items?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books create item response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.item) {
            throw new ZohoApiRequestError(
              `Zoho Books create item failed: ${payload.message ?? String(payload.code ?? 'missing item')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const entry = payload.item;
          const record: BooksItemDetailRecord = {
            itemId: String(entry.item_id ?? ''),
            name: String(entry.name ?? itemPayload.name),
            sku: entry.sku ? String(entry.sku) : itemPayload.sku,
            itemType: entry.item_type ? String(entry.item_type) : null,
            productType: entry.product_type ? String(entry.product_type) : null,
            rate:
              typeof entry.rate === 'number' || typeof entry.rate === 'string'
                ? entry.rate
                : itemPayload.rate,
            taxId: entry.tax_id ? String(entry.tax_id) : null,
            taxName: entry.tax_name ? String(entry.tax_name) : null,
            taxPercentage:
              typeof entry.tax_percentage === 'number' ? entry.tax_percentage : null,
            status: entry.status ? String(entry.status) : 'active',
            accountName: entry.account_name ? String(entry.account_name) : null,
            description: entry.description ? String(entry.description) : null,
          };

          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              providerMessage: payload.message ?? 'success',
              itemId: record.itemId,
              sku: record.sku,
              rate: record.rate,
            },
          };
        },
      });
    },

    /**
     * Retrieves Zoho Books tax configuration (/settings/taxes + /settings/taxes/preferences).
     */
    async getTaxConfiguration(
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksTaxConfigSummary>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      const [taxesRes, prefsRes] = await Promise.all([
        http.get<BooksTaxRecord[]>({
          provider: OAuthProvider.ZOHO_BOOKS,
          path: '/settings/taxes',
          query: { organization_id: organizationId, filter_by: 'Taxes.All', per_page: 200 },
          correlationId: options.correlationId,
          validateAndSummarize: (httpStatus, rawPayload) => {
            const endpoint = `/books/v3/settings/taxes?organization_id=${organizationId}`;
            if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
              throw new ZohoApiRequestError(
                'Invalid Zoho Books taxes response structure',
                502,
                'ZOHO_BOOKS_INVALID_SCHEMA',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const payload = rawPayload as BooksListPayload;
            if (payload.code !== 0 || !Array.isArray(payload.taxes)) {
              throw new ZohoApiRequestError(
                `Zoho Books taxes lookup failed: ${payload.message ?? String(payload.code ?? 'missing taxes')}`,
                502,
                'ZOHO_BOOKS_PROVIDER_ERROR',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const records: BooksTaxRecord[] = payload.taxes.map((entry) => ({
              taxId: String(entry.tax_id ?? ''),
              taxName: String(entry.tax_name ?? ''),
              taxPercentage:
                typeof entry.tax_percentage === 'number'
                  ? entry.tax_percentage
                  : Number(entry.tax_percentage ?? 0),
              taxType: entry.tax_type ? String(entry.tax_type) : null,
              isActive: entry.status ? String(entry.status).toLowerCase() === 'active' : true,
              isValueAdded: Boolean(entry.is_value_added ?? true),
              taxAuthorityName: entry.tax_authority_name ? String(entry.tax_authority_name) : null,
            }));
            return {
              data: records,
              recordCount: records.length,
              logSummary: {
                providerCode: payload.code,
                taxCount: records.length,
              },
            };
          },
        }),
        http.get<{ isTaxEnabled: boolean; isTaxRegistered: boolean }>({
          provider: OAuthProvider.ZOHO_BOOKS,
          path: '/settings/taxes/preferences',
          query: { organization_id: organizationId },
          correlationId: options.correlationId,
          validateAndSummarize: (httpStatus, rawPayload) => {
            const endpoint = `/books/v3/settings/taxes/preferences?organization_id=${organizationId}`;
            if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
              throw new ZohoApiRequestError(
                'Invalid Zoho Books tax preferences response structure',
                502,
                'ZOHO_BOOKS_INVALID_SCHEMA',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const payload = rawPayload as BooksListPayload;
            if (payload.code !== 0) {
              throw new ZohoApiRequestError(
                `Zoho Books tax preferences lookup failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
                502,
                'ZOHO_BOOKS_PROVIDER_ERROR',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const prefs = payload.tax_settings_preferences ?? {};
            const isTaxEnabled = Boolean(prefs.is_tax_enabled);
            const taxRegNo =
              typeof prefs.tax_reg_no === 'string' ? prefs.tax_reg_no.trim() : '';
            return {
              data: {
                isTaxEnabled,
                isTaxRegistered: Boolean(taxRegNo),
              },
              recordCount: 1,
              logSummary: {
                providerCode: payload.code,
                isTaxEnabled,
              },
            };
          },
        }),
      ]);

      return {
        provider: OAuthProvider.ZOHO_BOOKS,
        endpoint: `/books/v3/settings/taxes?organization_id=${organizationId}`,
        httpStatus: taxesRes.httpStatus,
        durationMs: taxesRes.durationMs + prefsRes.durationMs,
        retryCount: taxesRes.retryCount + prefsRes.retryCount,
        tokenRefreshed: taxesRes.tokenRefreshed || prefsRes.tokenRefreshed,
        organizationId,
        recordCount: taxesRes.data.length,
        data: {
          organizationId,
          isTaxEnabled: prefsRes.data.isTaxEnabled,
          isTaxRegistered: prefsRes.data.isTaxRegistered,
          taxes: taxesRes.data,
        },
      };
    },

    /**
     * Reads Zoho Books Sales Order field definitions (/settings/fields?entity=salesorder).
     */
    async getSalesOrderFields(
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksSalesOrderCustomFieldMeta[]>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.get<BooksSalesOrderCustomFieldMeta[]>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/settings/fields',
        query: { organization_id: organizationId, entity: 'salesorder' },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/settings/fields?organization_id=${organizationId}&entity=salesorder`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books salesorder fields response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !Array.isArray(payload.fields)) {
            throw new ZohoApiRequestError(
              `Zoho Books salesorder fields lookup failed: ${payload.message ?? String(payload.code ?? 'missing fields')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const records: BooksSalesOrderCustomFieldMeta[] = payload.fields.map((f) => ({
            apiName: String(f.api_name ?? f.field_name ?? ''),
            label: String(f.label ?? f.field_name_formatted ?? ''),
            dataType: String(f.data_type ?? ''),
            isCustomField: Boolean(f.is_custom_field),
            isActive: Boolean(f.is_active ?? true),
          }));
          return {
            data: records,
            recordCount: records.length,
            logSummary: {
              providerCode: payload.code,
              fieldCount: records.length,
              customFieldCount: records.filter((r) => r.isCustomField).length,
            },
          };
        },
      });
    },

    /**
     * Lists Zoho Books Sales Orders filtered by reference_number and/or customer_id (read-only).
     */
    async listSalesOrders(
      filters: {
        referenceNumber?: string;
        customerId?: string;
        perPage?: number;
        page?: number;
      } = {},
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksSalesOrderRecord[]>> {
      const organizationId = await resolveOrganizationId(options.correlationId);
      const perPage = filters.perPage ?? 50;

      return http.get<BooksSalesOrderRecord[]>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/salesorders',
        query: {
          organization_id: organizationId,
          per_page: perPage,
          page: filters.page,
          ...(filters.referenceNumber ? { reference_number: filters.referenceNumber } : {}),
          ...(filters.customerId ? { customer_id: filters.customerId } : {}),
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/salesorders?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books salesorders list response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !Array.isArray(payload.salesorders)) {
            throw new ZohoApiRequestError(
              `Zoho Books salesorders lookup failed: ${payload.message ?? String(payload.code ?? 'missing salesorders')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const records = payload.salesorders.map(mapBooksSalesOrder);
          return {
            data: records,
            recordCount: records.length,
            logSummary: {
              providerCode: payload.code,
              recordCount: records.length,
            },
          };
        },
      });
    },

    /**
     * Fetches a single Zoho Books Sales Order by ID (read-only).
     */
    async getSalesOrderById(
      salesOrderId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksSalesOrderRecord | null>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.get<BooksSalesOrderRecord | null>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: `/salesorders/${encodeURIComponent(salesOrderId)}`,
        query: { organization_id: organizationId },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/salesorders/${salesOrderId}?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books salesorder detail response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.salesorder) {
            throw new ZohoApiRequestError(
              `Zoho Books salesorder lookup failed: ${payload.message ?? String(payload.code ?? 'missing salesorder')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const record = mapBooksSalesOrder(payload.salesorder);
          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              salesOrderId: record.salesOrderId,
              salesOrderNumber: record.salesOrderNumber,
              status: record.status,
              total: record.total,
            },
          };
        },
      });
    },

    /**
     * Creates a Zoho Books Sales Order. Never retries blindly on timeout or uncertain outcome.
     */
    async createSalesOrder(
      salesOrderPayload: CreateBooksSalesOrderPayload,
      options: { correlationId?: string; idempotencyKey?: string; timeoutMs?: number } = {}
    ): Promise<ZohoGetResponse<BooksSalesOrderRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<BooksSalesOrderRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/salesorders',
        query: { organization_id: organizationId },
        body: salesOrderPayload,
        timeoutMs: options.timeoutMs,
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'salesorders',
          customerId: salesOrderPayload.customer_id,
          referenceNumber: salesOrderPayload.reference_number ?? null,
          lineItemsCount: salesOrderPayload.line_items.length,
          hasTaxIds: salesOrderPayload.line_items.some((li) => Boolean(li.tax_id)),
          containsSimulatedNonTaxLine: salesOrderPayload.line_items.some(isSimulatedNonTaxLineItem),
          hasCustomFields: Boolean(salesOrderPayload.custom_fields?.length),
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/salesorders?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books create salesorder response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.salesorder) {
            throw new ZohoApiRequestError(
              `Zoho Books create salesorder failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const record = mapBooksSalesOrder(payload.salesorder);
          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              createdSalesOrderId: record.salesOrderId,
              salesOrderNumber: record.salesOrderNumber,
              status: record.status,
              total: record.total,
            },
          };
        },
      });
    },

    /**
     * Marks a Zoho Books Draft Sales Order as Open so partial milestone invoices can link to it.
     */
    async markSalesOrderOpen(
      salesOrderId: string,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<{ markedOpen: boolean }>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<{ markedOpen: boolean }>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: `/salesorders/${encodeURIComponent(salesOrderId)}/status/open`,
        query: { organization_id: organizationId },
        body: {},
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'salesorders/status/open',
          salesOrderId,
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/salesorders/${salesOrderId}/status/open?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books salesorder status transition response',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0) {
            throw new ZohoApiRequestError(
              `Zoho Books markSalesOrderOpen failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          return {
            data: { markedOpen: true },
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              salesOrderId,
              newStatus: 'open',
            },
          };
        },
      });
    },

    /**
     * Lists Zoho Books Invoices filtered by reference_number, customer_id, or salesorder_id (read-only).
     */
    async listInvoices(
      filters: {
        referenceNumber?: string;
        customerId?: string;
        salesOrderId?: string;
        perPage?: number;
        page?: number;
      } = {},
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksInvoiceRecord[]>> {
      const organizationId = await resolveOrganizationId(options.correlationId);
      const perPage = filters.perPage ?? 50;

      return http.get<BooksInvoiceRecord[]>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/invoices',
        query: {
          organization_id: organizationId,
          per_page: perPage,
          page: filters.page,
          ...(filters.referenceNumber ? { reference_number: filters.referenceNumber } : {}),
          ...(filters.customerId ? { customer_id: filters.customerId } : {}),
          ...(filters.salesOrderId ? { salesorder_id: filters.salesOrderId } : {}),
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/invoices?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books invoices list response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !Array.isArray(payload.invoices)) {
            throw new ZohoApiRequestError(
              `Zoho Books invoices lookup failed: ${payload.message ?? String(payload.code ?? 'missing invoices')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const records = payload.invoices.map(mapBooksInvoice);
          return {
            data: records,
            recordCount: records.length,
            hasMorePage: Boolean(payload.page_context?.has_more_page),
            logSummary: {
              providerCode: payload.code,
              recordCount: records.length,
              hasMorePage: Boolean(payload.page_context?.has_more_page),
            },
          };
        },
      });
    },

    /**
     * Fetches a single Zoho Books Invoice by ID (read-only).
     * Returns null when Zoho Books responds with 404 or provider not-found (code 1002).
     */
    async getInvoiceById(
      invoiceId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksInvoiceRecord | null>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      try {
        return await http.get<BooksInvoiceRecord | null>({
          provider: OAuthProvider.ZOHO_BOOKS,
          path: `/invoices/${encodeURIComponent(invoiceId)}`,
          query: { organization_id: organizationId },
          correlationId: options.correlationId,
          validateAndSummarize: (httpStatus, rawPayload) => {
            const endpoint = `/books/v3/invoices/${invoiceId}?organization_id=${organizationId}`;
            if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
              throw new ZohoApiRequestError(
                'Invalid Zoho Books invoice detail response structure',
                502,
                'ZOHO_BOOKS_INVALID_SCHEMA',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const payload = rawPayload as BooksListPayload;
            if (
              payload.code === 1002 ||
              (payload.code !== 0 &&
                typeof payload.message === 'string' &&
                /\b(does not exist|not found)\b/i.test(payload.message))
            ) {
              return {
                data: null,
                recordCount: 0,
                logSummary: {
                  providerCode: payload.code,
                  invoiceId,
                  notFound: true,
                },
              };
            }
            if (payload.code !== 0 || !payload.invoice) {
              throw new ZohoApiRequestError(
                `Zoho Books invoice lookup failed: ${payload.message ?? String(payload.code ?? 'missing invoice')}`,
                502,
                'ZOHO_BOOKS_PROVIDER_ERROR',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const record = mapBooksInvoice(payload.invoice);
            return {
              data: record,
              recordCount: 1,
              logSummary: {
                providerCode: payload.code,
                invoiceId: record.invoiceId,
                invoiceNumber: record.invoiceNumber,
                status: record.status,
                total: record.total,
              },
            };
          },
        });
      } catch (error) {
        if (isBooksNotFoundError(error)) {
          return {
            provider: OAuthProvider.ZOHO_BOOKS,
            endpoint:
              error instanceof ZohoApiRequestError
                ? error.endpoint
                : `/books/v3/invoices/${invoiceId}?organization_id=${organizationId}`,
            httpStatus: 404,
            durationMs: error instanceof ZohoApiRequestError ? error.durationMs : 0,
            retryCount: error instanceof ZohoApiRequestError ? error.retryCount : 0,
            tokenRefreshed: false,
            organizationId,
            recordCount: 0,
            data: null,
          };
        }
        throw error;
      }
    },

    /**
     * Creates a Zoho Books Invoice. Never retries blindly on timeout or uncertain outcome.
     */
    async createInvoice(
      invoicePayload: CreateBooksInvoicePayload,
      options: { correlationId?: string; idempotencyKey?: string; timeoutMs?: number } = {}
    ): Promise<ZohoGetResponse<BooksInvoiceRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<BooksInvoiceRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/invoices',
        query: { organization_id: organizationId },
        body: invoicePayload,
        timeoutMs: options.timeoutMs,
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'invoices',
          customerId: invoicePayload.customer_id,
          salesOrderId: invoicePayload.salesorder_id ?? null,
          referenceNumber: invoicePayload.reference_number ?? null,
          lineItemsCount: invoicePayload.line_items.length,
          hasTaxIds: invoicePayload.line_items.some((li) => Boolean(li.tax_id)),
          containsSimulatedNonTaxLine: invoicePayload.line_items.some(isSimulatedNonTaxLineItem),
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/invoices?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books create invoice response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0 || !payload.invoice) {
            throw new ZohoApiRequestError(
              `Zoho Books create invoice failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const record = mapBooksInvoice(payload.invoice);
          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              createdInvoiceId: record.invoiceId,
              invoiceNumber: record.invoiceNumber,
              status: record.status,
              total: record.total,
            },
          };
        },
      });
    },

    /**
     * Marks a Zoho Books Draft Invoice as Sent so payments can be applied against it.
     */
    async markInvoiceSent(
      invoiceId: string,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<{ markedSent: boolean }>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<{ markedSent: boolean }>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: `/invoices/${encodeURIComponent(invoiceId)}/status/sent`,
        query: { organization_id: organizationId },
        body: {},
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'invoices/status/sent',
          invoiceId,
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/invoices/${invoiceId}/status/sent?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books invoice status transition response',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          if (payload.code !== 0) {
            throw new ZohoApiRequestError(
              `Zoho Books markInvoiceSent failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          return {
            data: { markedSent: true },
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              invoiceId,
              newStatus: 'sent',
            },
          };
        },
      });
    },

    /**
     * Lists Zoho Books Customer Payments filtered by reference_number or customer_id (read-only).
     */
    async listCustomerPayments(
      filters: {
        referenceNumber?: string;
        customerId?: string;
        perPage?: number;
        page?: number;
      } = {},
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksCustomerPaymentRecord[]>> {
      const organizationId = await resolveOrganizationId(options.correlationId);
      const perPage = filters.perPage ?? 50;

      return http.get<BooksCustomerPaymentRecord[]>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/customerpayments',
        query: {
          organization_id: organizationId,
          per_page: perPage,
          page: filters.page,
          ...(filters.referenceNumber ? { reference_number: filters.referenceNumber } : {}),
          ...(filters.customerId ? { customer_id: filters.customerId } : {}),
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/customerpayments?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books customerpayments list response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          const rawPayments = Array.isArray(payload.customer_payments)
            ? payload.customer_payments
            : Array.isArray(payload.customerpayments)
              ? payload.customerpayments
              : null;

          if (payload.code !== 0 || rawPayments === null) {
            throw new ZohoApiRequestError(
              `Zoho Books customer_payments lookup failed: ${payload.message ?? String(payload.code ?? 'missing customer_payments')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const records = rawPayments.map(mapBooksCustomerPayment);
          return {
            data: records,
            recordCount: records.length,
            logSummary: {
              providerCode: payload.code,
              recordCount: records.length,
            },
          };
        },
      });
    },

    /**
     * Fetches a single Zoho Books Customer Payment by ID (read-only).
     * Returns null when Zoho Books responds with 404 or provider not-found (code 1002).
     */
    async getCustomerPaymentById(
      paymentId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<BooksCustomerPaymentRecord | null>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      try {
        return await http.get<BooksCustomerPaymentRecord | null>({
          provider: OAuthProvider.ZOHO_BOOKS,
          path: `/customerpayments/${encodeURIComponent(paymentId)}`,
          query: { organization_id: organizationId },
          correlationId: options.correlationId,
          validateAndSummarize: (httpStatus, rawPayload) => {
            const endpoint = `/books/v3/customerpayments/${paymentId}?organization_id=${organizationId}`;
            if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
              throw new ZohoApiRequestError(
                'Invalid Zoho Books customerpayment detail response structure',
                502,
                'ZOHO_BOOKS_INVALID_SCHEMA',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const payload = rawPayload as BooksListPayload;
            if (
              payload.code === 1002 ||
              (payload.code !== 0 &&
                typeof payload.message === 'string' &&
                /\b(does not exist|not found)\b/i.test(payload.message))
            ) {
              return {
                data: null,
                recordCount: 0,
                logSummary: {
                  providerCode: payload.code,
                  paymentId,
                  notFound: true,
                },
              };
            }
            const rawPayment = payload.payment ?? payload.customerpayment;
            if (payload.code !== 0 || !rawPayment) {
              throw new ZohoApiRequestError(
                `Zoho Books customerpayment lookup failed: ${payload.message ?? String(payload.code ?? 'missing payment')}`,
                502,
                'ZOHO_BOOKS_PROVIDER_ERROR',
                { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
              );
            }
            const record = mapBooksCustomerPayment(rawPayment);
            return {
              data: record,
              recordCount: 1,
              logSummary: {
                providerCode: payload.code,
                paymentId: record.paymentId,
                paymentNumber: record.paymentNumber,
                amount: record.amount,
              },
            };
          },
        });
      } catch (error) {
        if (isBooksNotFoundError(error)) {
          return {
            provider: OAuthProvider.ZOHO_BOOKS,
            endpoint:
              error instanceof ZohoApiRequestError
                ? error.endpoint
                : `/books/v3/customerpayments/${paymentId}?organization_id=${organizationId}`,
            httpStatus: 404,
            durationMs: error instanceof ZohoApiRequestError ? error.durationMs : 0,
            retryCount: error instanceof ZohoApiRequestError ? error.retryCount : 0,
            tokenRefreshed: false,
            organizationId,
            recordCount: 0,
            data: null,
          };
        }
        throw error;
      }
    },

    /**
     * Records a Zoho Books Customer Payment allocated to invoice(s). Never retries blindly on timeout.
     */
    async createCustomerPayment(
      paymentPayload: CreateBooksCustomerPaymentPayload,
      options: { correlationId?: string; idempotencyKey?: string; timeoutMs?: number } = {}
    ): Promise<ZohoGetResponse<BooksCustomerPaymentRecord>> {
      const organizationId = await resolveOrganizationId(options.correlationId);

      return http.post<BooksCustomerPaymentRecord>({
        provider: OAuthProvider.ZOHO_BOOKS,
        path: '/customerpayments',
        query: { organization_id: organizationId },
        body: paymentPayload,
        timeoutMs: options.timeoutMs,
        retryTransient: false,
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        requestLogSummary: {
          resource: 'customerpayments',
          customerId: paymentPayload.customer_id,
          paymentMode: paymentPayload.payment_mode,
          amount: paymentPayload.amount,
          referenceNumber: paymentPayload.reference_number ?? null,
          invoicesCount: paymentPayload.invoices.length,
        },
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/books/v3/customerpayments?organization_id=${organizationId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho Books create customerpayment response structure',
              502,
              'ZOHO_BOOKS_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const payload = rawPayload as BooksListPayload;
          const rawPayment = payload.payment ?? payload.customerpayment;
          if (payload.code !== 0 || !rawPayment) {
            throw new ZohoApiRequestError(
              `Zoho Books create customerpayment failed: ${payload.message ?? String(payload.code ?? 'unknown')}`,
              502,
              'ZOHO_BOOKS_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }
          const record = mapBooksCustomerPayment(rawPayment);
          return {
            data: record,
            recordCount: 1,
            logSummary: {
              providerCode: payload.code,
              createdPaymentId: record.paymentId,
              paymentNumber: record.paymentNumber,
              amount: record.amount,
            },
          };
        },
      });
    },
  };
}

export const booksClient = createBooksClient();
