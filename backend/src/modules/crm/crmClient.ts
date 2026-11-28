import { OAuthProvider } from '@prisma/client';
import { type ApiLogWriter } from '../../lib/apiLogWriter';
import {
  createZohoHttpClient,
  ZohoApiRequestError,
  type TokenProvider,
  type ZohoGetResponse,
} from '../../lib/zohoHttpClient';
import { oauthTokenService } from '../oauth/oauthTokenService';

export type CrmModuleName = 'Deals' | 'Accounts' | 'Contacts' | 'Products';

export interface CrmDealSummary {
  id: string;
  stage?: string;
}

export interface CrmPicklistOption {
  displayValue: string;
  actualValue: string;
}

export interface CrmFieldMetadata {
  apiName: string;
  fieldLabel: string;
  dataType: string;
  customField: boolean;
  required: boolean;
  readOnly: boolean;
  picklistValues: CrmPicklistOption[];
}

export interface CrmRecord {
  id: string;
  [apiName: string]: unknown;
}

interface CrmDealsApiPayload {
  data?: Array<{ id?: string; Stage?: string }>;
  info?: { count?: number; more_records?: boolean };
  code?: string;
  message?: string;
  status?: string;
}

interface CrmFieldsMetadataPayload {
  fields?: Array<{
    api_name?: string;
    field_label?: string;
    data_type?: string;
    custom_field?: boolean;
    system_mandatory?: boolean;
    read_only?: boolean;
    pick_list_values?: Array<{
      display_value?: string;
      actual_value?: string;
    }>;
  }>;
  code?: string;
  message?: string;
  status?: string;
}

interface CrmRecordsListPayload {
  data?: Array<Record<string, unknown>>;
  info?: { count?: number; more_records?: boolean };
  code?: string;
  message?: string;
  status?: string;
}

interface CrmWriteResponsePayload {
  data?: Array<{
    code?: string;
    status?: string;
    message?: string;
    details?: { id?: string };
  }>;
  code?: string;
  message?: string;
  status?: string;
}

export function createCrmClient(deps: {
  tokenProvider?: TokenProvider;
  fetchImpl?: typeof fetch;
  apiLogWriter?: ApiLogWriter;
} = {}) {
  const http = createZohoHttpClient({
    tokenProvider: deps.tokenProvider ?? oauthTokenService,
    fetchImpl: deps.fetchImpl,
    apiLogWriter: deps.apiLogWriter,
  });

  return {
    /**
     * Read-only verification call to Zoho CRM v7 Deals endpoint.
     * Strips sensitive fields and stores only non-sensitive summary metadata in ApiLog.
     */
    listDealsSample(
      options: { perPage?: number; correlationId?: string } = {}
    ): Promise<ZohoGetResponse<CrmDealSummary[]>> {
      const perPage = options.perPage ?? 5;
      return http.get<CrmDealSummary[]>({
        provider: OAuthProvider.CRM,
        path: '/Deals',
        query: { fields: 'id,Stage', per_page: perPage },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: [],
              recordCount: 0,
              logSummary: { recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho CRM Deals response structure',
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              {
                httpStatus,
                endpoint: `/crm/v7/Deals?fields=id%2CStage&per_page=${perPage}`,
                durationMs: 0,
                retryCount: 0,
              }
            );
          }

          const payload = rawPayload as CrmDealsApiPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM returned error payload: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              {
                httpStatus,
                endpoint: `/crm/v7/Deals?fields=id%2CStage&per_page=${perPage}`,
                durationMs: 0,
                retryCount: 0,
              }
            );
          }

          if (!Array.isArray(payload.data)) {
            throw new ZohoApiRequestError(
              'Zoho CRM response missing expected data array',
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              {
                httpStatus,
                endpoint: `/crm/v7/Deals?fields=id%2CStage&per_page=${perPage}`,
                durationMs: 0,
                retryCount: 0,
              }
            );
          }

          const records: CrmDealSummary[] = payload.data.map((item) => ({
            id: String(item.id ?? ''),
            stage: item.Stage,
          }));

          return {
            data: records,
            recordCount: records.length,
            logSummary: {
              recordCount: records.length,
              moreRecords: payload.info?.more_records ?? false,
            },
          };
        },
      });
    },

    /**
     * Retrieves Zoho CRM v7 field metadata for a module.
     */
    getModuleFieldsMetadata(
      moduleName: CrmModuleName,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<CrmFieldMetadata[]>> {
      return http.get<CrmFieldMetadata[]>({
        provider: OAuthProvider.CRM,
        path: '/settings/fields',
        query: { module: moduleName },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/settings/fields?module=${moduleName}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM fields metadata response for ${moduleName}`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmFieldsMetadataPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.fields))) {
            throw new ZohoApiRequestError(
              `Zoho CRM metadata error for ${moduleName}: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          if (!Array.isArray(payload.fields)) {
            throw new ZohoApiRequestError(
              `Zoho CRM metadata missing fields array for ${moduleName}`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const fields: CrmFieldMetadata[] = payload.fields
            .filter((f): f is NonNullable<typeof f> & { api_name: string } => Boolean(f.api_name))
            .map((f) => ({
              apiName: f.api_name,
              fieldLabel: f.field_label ?? f.api_name,
              dataType: f.data_type ?? 'unknown',
              customField: Boolean(f.custom_field),
              required: Boolean(f.system_mandatory),
              readOnly: Boolean(f.read_only),
              picklistValues: Array.isArray(f.pick_list_values)
                ? f.pick_list_values
                    .filter((opt) => opt.actual_value || opt.display_value)
                    .map((opt) => ({
                      displayValue: String(opt.display_value ?? opt.actual_value ?? ''),
                      actualValue: String(opt.actual_value ?? opt.display_value ?? ''),
                    }))
                : [],
            }));

          return {
            data: fields,
            recordCount: fields.length,
            logSummary: {
              module: moduleName,
              fieldCount: fields.length,
              customFieldCount: fields.filter((f) => f.customField).length,
            },
          };
        },
      });
    },

    /**
     * Read-only record listing for any supported Zoho CRM v7 module using explicit metadata API names.
     */
    listModuleRecords(
      moduleName: CrmModuleName,
      fields: string[],
      options: { perPage?: number; page?: number; correlationId?: string } = {}
    ): Promise<ZohoGetResponse<{ records: CrmRecord[]; moreRecords: boolean }>> {
      const perPage = options.perPage ?? 10;
      const page = options.page ?? 1;
      const sanitizedFields = Array.from(new Set(['id', ...fields])).slice(0, 50);

      return http.get<{ records: CrmRecord[]; moreRecords: boolean }>({
        provider: OAuthProvider.CRM,
        path: `/${moduleName}`,
        query: {
          fields: sanitizedFields.join(','),
          per_page: perPage,
          page,
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/${moduleName}`;
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: { records: [], moreRecords: false },
              recordCount: 0,
              logSummary: { module: moduleName, recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM ${moduleName} records response structure`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmRecordsListPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} error: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          if (!Array.isArray(payload.data)) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} response missing data array`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const records: CrmRecord[] = payload.data.map((row) => ({
            id: String(row.id ?? ''),
            ...row,
          }));
          const moreRecords = Boolean(payload.info?.more_records);

          return {
            data: { records, moreRecords },
            recordCount: records.length,
            logSummary: {
              module: moduleName,
              recordCount: records.length,
              moreRecords,
              requestedFieldCount: sanitizedFields.length,
            },
          };
        },
      });
    },

    /**
     * Searches Deals by Stage via Zoho CRM v7 search endpoint (read-only).
     */
    searchDealsByStage(
      stage: string,
      options: { perPage?: number; page?: number; correlationId?: string } = {}
    ): Promise<ZohoGetResponse<{ records: CrmRecord[]; moreRecords: boolean }>> {
      const perPage = options.perPage ?? 50;
      const page = options.page ?? 1;

      return http.get<{ records: CrmRecord[]; moreRecords: boolean }>({
        provider: OAuthProvider.CRM,
        path: '/Deals/search',
        query: {
          criteria: `(Stage:equals:${stage})`,
          per_page: perPage,
          page,
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = '/crm/v7/Deals/search';
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: { records: [], moreRecords: false },
              recordCount: 0,
              logSummary: { module: 'Deals', stage, recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho CRM Deals search response structure',
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmRecordsListPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM Deals search error: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const records: CrmRecord[] = Array.isArray(payload.data)
            ? payload.data.map((row) => ({ id: String(row.id ?? ''), ...row }))
            : [];
          const moreRecords = Boolean(payload.info?.more_records);

          return {
            data: { records, moreRecords },
            recordCount: records.length,
            logSummary: {
              module: 'Deals',
              stage,
              recordCount: records.length,
              moreRecords,
            },
          };
        },
      });
    },

    /**
     * Fetches a single Zoho CRM v7 module record by ID (read-only).
     */
    getRecordById(
      moduleName: CrmModuleName,
      recordId: string,
      options: { correlationId?: string } = {}
    ): Promise<ZohoGetResponse<CrmRecord | null>> {
      return http.get<CrmRecord | null>({
        provider: OAuthProvider.CRM,
        path: `/${moduleName}/${encodeURIComponent(recordId)}`,
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/${moduleName}/${recordId}`;
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: null,
              recordCount: 0,
              logSummary: { module: moduleName, recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM ${moduleName} detail response structure`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmRecordsListPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} detail error: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const first = Array.isArray(payload.data) ? payload.data[0] : undefined;
          const record: CrmRecord | null = first ? { id: String(first.id ?? recordId), ...first } : null;

          return {
            data: record,
            recordCount: record ? 1 : 0,
            logSummary: {
              module: moduleName,
              recordCount: record ? 1 : 0,
            },
          };
        },
      });
    },

    /**
     * Fetches Products related to a Deal via Zoho CRM v7 related-list endpoint (read-only).
     */
    getDealRelatedProducts(
      dealId: string,
      fields: string[] = ['id', 'Product_Name', 'Product_Code', 'Unit_Price'],
      options: { perPage?: number; correlationId?: string } = {}
    ): Promise<ZohoGetResponse<CrmRecord[]>> {
      const perPage = options.perPage ?? 50;
      const sanitizedFields = Array.from(new Set(['id', ...fields])).slice(0, 50);

      return http.get<CrmRecord[]>({
        provider: OAuthProvider.CRM,
        path: `/Deals/${encodeURIComponent(dealId)}/Products`,
        query: {
          fields: sanitizedFields.join(','),
          per_page: perPage,
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/Deals/${dealId}/Products`;
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: [],
              recordCount: 0,
              logSummary: { module: 'Deals/Products', recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho CRM Deal Products response structure',
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmRecordsListPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM Deal Products error: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const records: CrmRecord[] = Array.isArray(payload.data)
            ? payload.data.map((row) => ({ id: String(row.id ?? ''), ...row }))
            : [];

          return {
            data: records,
            recordCount: records.length,
            logSummary: {
              module: 'Deals/Products',
              recordCount: records.length,
            },
          };
        },
      });
    },

    /**
     * Generic read-only search across a Zoho CRM v7 module using criteria.
     */
    searchModuleRecords(
      moduleName: CrmModuleName,
      criteria: string,
      options: { perPage?: number; page?: number; correlationId?: string } = {}
    ): Promise<ZohoGetResponse<{ records: CrmRecord[]; moreRecords: boolean }>> {
      const perPage = options.perPage ?? 50;
      const page = options.page ?? 1;

      return http.get<{ records: CrmRecord[]; moreRecords: boolean }>({
        provider: OAuthProvider.CRM,
        path: `/${moduleName}/search`,
        query: {
          criteria,
          per_page: perPage,
          page,
        },
        correlationId: options.correlationId,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/${moduleName}/search`;
          if (httpStatus === 204 || rawPayload === null) {
            return {
              data: { records: [], moreRecords: false },
              recordCount: 0,
              logSummary: { module: moduleName, recordCount: 0, httpStatus: 204 },
            };
          }

          if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM ${moduleName} search response structure`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmRecordsListPayload;
          if (payload.status === 'error' || (payload.code && !Array.isArray(payload.data))) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} search error: ${payload.message ?? payload.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_PROVIDER_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const records: CrmRecord[] = Array.isArray(payload.data)
            ? payload.data.map((row) => ({ id: String(row.id ?? ''), ...row }))
            : [];
          const moreRecords = Boolean(payload.info?.more_records);

          return {
            data: { records, moreRecords },
            recordCount: records.length,
            logSummary: {
              module: moduleName,
              recordCount: records.length,
              moreRecords,
            },
          };
        },
      });
    },

    /**
     * Creates a single record in Zoho CRM v7 and logs only non-PII summary metadata.
     */
    createModuleRecord(
      moduleName: CrmModuleName,
      recordPayload: Record<string, unknown>,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<{ id: string }>> {
      return http.post<{ id: string }>({
        provider: OAuthProvider.CRM,
        path: `/${moduleName}`,
        body: { data: [recordPayload] },
        requestLogSummary: {
          module: moduleName,
          fieldNames: Object.keys(recordPayload),
        },
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/${moduleName}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM ${moduleName} create response structure`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmWriteResponsePayload;
          const first = Array.isArray(payload.data) ? payload.data[0] : undefined;
          const createdId = first?.details?.id;

          if (
            payload.status === 'error' ||
            !first ||
            first.status === 'error' ||
            first.code !== 'SUCCESS' ||
            !createdId
          ) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} create failed: ${first?.message ?? payload.message ?? first?.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_WRITE_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          return {
            data: { id: String(createdId) },
            recordCount: 1,
            logSummary: {
              module: moduleName,
              createdId: String(createdId),
              code: first.code,
            },
          };
        },
      });
    },

    /**
     * Associates a CRM Product with a Deal via Zoho CRM v7 related-list endpoint.
     */
    associateDealProduct(
      dealId: string,
      productId: string,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<{ associated: boolean }>> {
      return http.put<{ associated: boolean }>({
        provider: OAuthProvider.CRM,
        path: `/Deals/${encodeURIComponent(dealId)}/Products`,
        body: { data: [{ id: productId }] },
        requestLogSummary: {
          module: 'Deals/Products',
          dealId,
          productId,
        },
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/Deals/${dealId}/Products`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              'Invalid Zoho CRM Deal Product association response',
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmWriteResponsePayload;
          const first = Array.isArray(payload.data) ? payload.data[0] : undefined;
          if (payload.status === 'error' || !first || first.status === 'error' || first.code !== 'SUCCESS') {
            throw new ZohoApiRequestError(
              `Zoho CRM Deal Product association failed: ${first?.message ?? payload.message ?? first?.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_WRITE_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          return {
            data: { associated: true },
            recordCount: 1,
            logSummary: {
              module: 'Deals/Products',
              dealId,
              productId,
              code: first.code,
            },
          };
        },
      });
    },

    /**
     * Updates specific integration-owned fields on a single CRM v7 record without modifying CRM-owned fields.
     */
    updateModuleRecord(
      moduleName: CrmModuleName,
      recordId: string,
      recordPayload: Record<string, unknown>,
      options: { correlationId?: string; idempotencyKey?: string } = {}
    ): Promise<ZohoGetResponse<{ id: string; updated: boolean }>> {
      return http.put<{ id: string; updated: boolean }>({
        provider: OAuthProvider.CRM,
        path: `/${moduleName}/${encodeURIComponent(recordId)}`,
        body: { data: [recordPayload] },
        requestLogSummary: {
          module: moduleName,
          recordId,
          fieldNames: Object.keys(recordPayload),
        },
        correlationId: options.correlationId,
        idempotencyKey: options.idempotencyKey,
        validateAndSummarize: (httpStatus, rawPayload) => {
          const endpoint = `/crm/v7/${moduleName}/${recordId}`;
          if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
            throw new ZohoApiRequestError(
              `Invalid Zoho CRM ${moduleName} update response structure`,
              502,
              'ZOHO_CRM_INVALID_SCHEMA',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          const payload = rawPayload as CrmWriteResponsePayload;
          const first = Array.isArray(payload.data) ? payload.data[0] : undefined;
          const updatedId = first?.details?.id ?? recordId;

          if (
            payload.status === 'error' ||
            !first ||
            first.status === 'error' ||
            first.code !== 'SUCCESS'
          ) {
            throw new ZohoApiRequestError(
              `Zoho CRM ${moduleName} update failed: ${first?.message ?? payload.message ?? first?.code ?? 'unknown'}`,
              502,
              'ZOHO_CRM_WRITE_ERROR',
              { httpStatus, endpoint, durationMs: 0, retryCount: 0 }
            );
          }

          return {
            data: { id: String(updatedId), updated: true },
            recordCount: 1,
            logSummary: {
              module: moduleName,
              recordId: String(updatedId),
              code: first.code,
            },
          };
        },
      });
    },
  };
}

export const crmClient = createCrmClient();
