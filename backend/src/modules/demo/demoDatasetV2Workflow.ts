import crypto from 'node:crypto';
import { Prisma, type ProductMapping } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { createBooksClient } from '../books/booksClient';
import { createCrmClient } from '../crm/crmClient';
import { customerSyncService } from '../customers/customerSyncService';
import { roundCurrency, toDecimal, type TaxModeValue } from '../finance/financialCalculator';
import { milestoneInvoiceService } from '../invoices/milestoneInvoiceService';
import { salesOrderSyncService } from '../salesOrders/salesOrderSyncService';
import {
  DEMO_CUSTOMERS_V2,
  DEMO_DEALS_V2,
  DEMO_PRODUCTS_V2,
  PRESERVED_DUAL_INVOICE_DEMO_RECORDS,
  PRESERVED_LIVE_DEMO_RECORDS,
  type DemoDealFixtureV2,
} from './demoDatasetV2';

export interface ProductMappingRepository {
  findByCrmProductId(crmProductId: string): Promise<ProductMapping | null>;
  upsertMapping(data: {
    crmProductId: string;
    crmProductName: string;
    zohoItemId: string;
    zohoItemName: string;
    defaultUnitPrice: Prisma.Decimal;
    currency: string;
  }): Promise<ProductMapping>;
}

export const prismaProductMappingRepository: ProductMappingRepository = {
  findByCrmProductId(crmProductId) {
    return prisma.productMapping.findUnique({ where: { crmProductId } });
  },
  upsertMapping(data) {
    return prisma.productMapping.upsert({
      where: { crmProductId: data.crmProductId },
      create: {
        crmProductId: data.crmProductId,
        crmProductName: data.crmProductName,
        zohoItemId: data.zohoItemId,
        zohoItemName: data.zohoItemName,
        defaultUnitPrice: data.defaultUnitPrice,
        currency: data.currency,
        isActive: true,
      },
      update: {
        crmProductName: data.crmProductName,
        zohoItemId: data.zohoItemId,
        zohoItemName: data.zohoItemName,
        defaultUnitPrice: data.defaultUnitPrice,
        isActive: true,
      },
    });
  },
};

export interface V2MappingOperation {
  productKey: string;
  productCode: string;
  unitPrice: number;
  action:
    | 'INTENTIONALLY_UNMAPPED'
    | 'REUSE_EXISTING'
    | 'DRY_RUN_CREATE_ITEM_AND_MAPPING'
    | 'CREATED_ITEM_AND_MAPPING'
    | 'DRY_RUN_UPSERT_MAPPING_FOR_EXISTING_ITEM'
    | 'PRICE_MISMATCH_BLOCKED';
  zohoItemId: string | null;
  details: string;
}

export interface V2DealWorkflowResult {
  mode: 'DRY_RUN' | 'EXECUTED';
  dealKey: string;
  scenarioCode: string;
  crmDealId: string;
  disposition: DemoDealFixtureV2['expectedBooksDisposition'];
  customerSyncOutcome: string | null;
  salesOrderOutcome: string | null;
  scheduleOutcome: string | null;
  signingInvoiceOutcome: string | null;
  dueProcessResults: Array<{ milestoneType: string; outcome: string }>;
  blockerReason?: string;
}

export type V2WorkflowBooksClient = Pick<
  ReturnType<typeof createBooksClient>,
  'listItemsForDiscovery' | 'createItem'
>;

export type V2WorkflowCrmClient = Pick<
  ReturnType<typeof createCrmClient>,
  'searchModuleRecords' | 'getRecordById'
>;

export function assertNotPreservedProductionDealId(crmDealId: string): void {
  const trimmed = crmDealId.trim();
  if (
    trimmed === PRESERVED_LIVE_DEMO_RECORDS.crmDealId ||
    trimmed === PRESERVED_DUAL_INVOICE_DEMO_RECORDS.crmDealId
  ) {
    throw new Error(
      `Safety block: preserved production demo deal "${trimmed}" must never be modified by V2 dataset workflows.`
    );
  }
}

export function assertNotPreservedProductionAccountId(crmAccountId: string): void {
  const trimmed = crmAccountId.trim();
  if (
    trimmed === PRESERVED_LIVE_DEMO_RECORDS.crmAccountId ||
    trimmed === PRESERVED_DUAL_INVOICE_DEMO_RECORDS.crmAccountId
  ) {
    throw new Error(
      `Safety block: preserved production CRM Account "${trimmed}" must never be modified by V2 dataset workflows.`
    );
  }
}

export function assertNotPreservedProductionContactId(
  crmContactId: string | null | undefined
): void {
  if (!crmContactId) return;
  const trimmed = crmContactId.trim();
  if (
    trimmed === PRESERVED_LIVE_DEMO_RECORDS.crmContactId ||
    trimmed === PRESERVED_DUAL_INVOICE_DEMO_RECORDS.crmContactId
  ) {
    throw new Error(
      `Safety block: preserved production CRM Contact "${trimmed}" must never be modified by V2 dataset workflows.`
    );
  }
}

export function createDemoDatasetV2Workflow(deps: {
  books?: V2WorkflowBooksClient;
  crm?: V2WorkflowCrmClient;
  mappingRepo?: ProductMappingRepository;
  customerSync?: Pick<typeof customerSyncService, 'syncCustomer'>;
  salesOrderSync?: Pick<typeof salesOrderSyncService, 'syncSalesOrder'>;
  milestoneInvoice?: Pick<
    typeof milestoneInvoiceService,
    'scheduleMilestonesOnly' | 'issueMilestoneInvoice' | 'processDueScheduledInvoices'
  >;
} = {}) {
  const books = deps.books ?? createBooksClient();
  const crm = deps.crm ?? createCrmClient();
  const mappingRepo = deps.mappingRepo ?? prismaProductMappingRepository;
  const customerSync = deps.customerSync ?? customerSyncService;
  const salesOrderSync = deps.salesOrderSync ?? salesOrderSyncService;
  const milestoneInvoice = deps.milestoneInvoice ?? milestoneInvoiceService;

  async function syncProductMappings(options: {
    execute?: boolean;
    correlationId?: string;
  } = {}): Promise<{
    mode: 'DRY_RUN' | 'EXECUTED';
    operations: V2MappingOperation[];
  }> {
    const execute = Boolean(options.execute);
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const existingBooksItems = (await books.listItemsForDiscovery({ perPage: 200, correlationId }))
      .data;
    const bySku = new Map<string, (typeof existingBooksItems)[number]>();
    const byId = new Map<string, (typeof existingBooksItems)[number]>();
    for (const item of existingBooksItems) {
      if (item.sku) bySku.set(item.sku, item);
      if (item.itemId) byId.set(item.itemId, item);
    }

    const operations: V2MappingOperation[] = [];
    for (const prod of DEMO_PRODUCTS_V2) {
      if (prod.requiresManualMapping) {
        operations.push({
          productKey: prod.key,
          productCode: prod.productCode,
          unitPrice: prod.unitPrice,
          action: 'INTENTIONALLY_UNMAPPED',
          zohoItemId: null,
          details: 'Skipped intentionally for S14_UNMAPPED_PRODUCT manual-exception scenario.',
        });
        continue;
      }

      const expectedPrice = roundCurrency(toDecimal(String(prod.unitPrice)));
      const matchedItem = prod.mappedBooksItemId
        ? byId.get(prod.mappedBooksItemId)
        : bySku.get(prod.productCode);

      if (matchedItem) {
        if (matchedItem.rate !== null && matchedItem.rate !== undefined) {
          const itemRate = roundCurrency(toDecimal(String(matchedItem.rate)));
          if (!itemRate.equals(expectedPrice)) {
            operations.push({
              productKey: prod.key,
              productCode: prod.productCode,
              unitPrice: prod.unitPrice,
              action: 'PRICE_MISMATCH_BLOCKED',
              zohoItemId: matchedItem.itemId,
              details: `Books Item ${matchedItem.itemId} rate (${itemRate.toFixed(2)}) != fixture unitPrice (${expectedPrice.toFixed(2)}); refusing to silently alter prices.`,
            });
            continue;
          }
        }

        const existingLocal = await mappingRepo.findByCrmProductId(prod.productCode);
        if (execute && !existingLocal) {
          await mappingRepo.upsertMapping({
            crmProductId: prod.productCode,
            crmProductName: prod.productName,
            zohoItemId: matchedItem.itemId,
            zohoItemName: matchedItem.name || prod.productName,
            defaultUnitPrice: expectedPrice,
            currency: 'AED',
          });
        }
        operations.push({
          productKey: prod.key,
          productCode: prod.productCode,
          unitPrice: prod.unitPrice,
          action: existingLocal
            ? 'REUSE_EXISTING'
            : execute
              ? 'CREATED_ITEM_AND_MAPPING'
              : 'DRY_RUN_UPSERT_MAPPING_FOR_EXISTING_ITEM',
          zohoItemId: matchedItem.itemId,
          details: `Matched Books Item ${matchedItem.itemId} (${prod.productCode}) at AED ${expectedPrice.toFixed(2)}.`,
        });
        continue;
      }

      if (!execute) {
        operations.push({
          productKey: prod.key,
          productCode: prod.productCode,
          unitPrice: prod.unitPrice,
          action: 'DRY_RUN_CREATE_ITEM_AND_MAPPING',
          zohoItemId: prod.mappedBooksItemId,
          details: `Will create Books service item SKU=${prod.productCode} at rate=${expectedPrice.toFixed(2)} and persist ProductMapping.`,
        });
        continue;
      }

      const created = await books.createItem(
        {
          name: prod.productName,
          sku: prod.productCode,
          rate: prod.unitPrice,
          product_type: 'service',
          item_type: 'sales',
          description: `V2 dataset fixture SKU (${prod.productCode})`,
        },
        {
          correlationId,
          idempotencyKey: `books-item:v2:${prod.productCode}`,
        }
      );

      await mappingRepo.upsertMapping({
        crmProductId: prod.productCode,
        crmProductName: prod.productName,
        zohoItemId: created.data.itemId,
        zohoItemName: created.data.name || prod.productName,
        defaultUnitPrice: expectedPrice,
        currency: 'AED',
      });

      operations.push({
        productKey: prod.key,
        productCode: prod.productCode,
        unitPrice: prod.unitPrice,
        action: 'CREATED_ITEM_AND_MAPPING',
        zohoItemId: created.data.itemId,
        details: `Created Books Item ${created.data.itemId} (${prod.productCode}) at AED ${expectedPrice.toFixed(2)}.`,
      });
    }

    return {
      mode: execute ? 'EXECUTED' : 'DRY_RUN',
      operations,
    };
  }

  async function runPerDeal(options: {
    dealKey?: string;
    crmDealId?: string;
    crmAccountId?: string;
    crmContactId?: string;
    execute?: boolean;
    taxMode?: TaxModeValue;
    issueSigning?: boolean;
    processDueForDeal?: boolean;
    correlationId?: string;
  }): Promise<V2DealWorkflowResult> {
    if (!options.dealKey && !options.crmDealId) {
      throw new Error(
        'Strict per-deal control: supply --deal-key=<deal-v2-XX> or --deal-id=<crmDealId>.'
      );
    }

    const execute = Boolean(options.execute);
    const taxMode: TaxModeValue = options.taxMode ?? 'DEMO_SIMULATED_VAT';
    const correlationId = options.correlationId ?? crypto.randomUUID();

    let fixture: DemoDealFixtureV2 | undefined;
    if (options.dealKey) {
      fixture = DEMO_DEALS_V2.find((d) => d.dealKey === options.dealKey);
      if (!fixture) {
        throw new Error(`Unknown V2 dealKey "${options.dealKey}".`);
      }
    }

    let resolvedDealId = options.crmDealId?.trim();
    if (!resolvedDealId && fixture) {
      const searched = await crm.searchModuleRecords(
        'Deals',
        `(Deal_Name:equals:${fixture.dealName})`,
        { correlationId }
      );
      const matched = searched.data.records.find((r) => r.Deal_Name === fixture!.dealName);
      if (!matched?.id) {
        throw new Error(
          `CRM Deal for ${fixture.dealKey} ("${fixture.dealName}") not found; run seedDemoDatasetV2 --execute first.`
        );
      }
      resolvedDealId = matched.id;
    }

    assertNotPreservedProductionDealId(resolvedDealId!);

    let crmAccountId = options.crmAccountId?.trim();
    let crmContactId = options.crmContactId?.trim();

    if (!crmAccountId) {
      const crmDeal = (await crm.getRecordById('Deals', resolvedDealId!, { correlationId })).data;
      if (!crmDeal) {
        throw new Error(`CRM Deal ${resolvedDealId} not found.`);
      }
      if (!fixture) {
        fixture = DEMO_DEALS_V2.find((d) => d.dealName === crmDeal.Deal_Name);
      }
      const accRef = crmDeal.Account_Name as { id?: string } | null | undefined;
      const conRef = crmDeal.Contact_Name as { id?: string } | null | undefined;
      crmAccountId = accRef?.id ? String(accRef.id) : undefined;
      crmContactId = conRef?.id ? String(conRef.id) : crmContactId;
      if (!crmAccountId) {
        throw new Error(`CRM Deal ${resolvedDealId} has no Account_Name lookup.`);
      }
    }

    assertNotPreservedProductionAccountId(crmAccountId);
    assertNotPreservedProductionContactId(crmContactId);

    const dealKey = fixture?.dealKey ?? `crm:${resolvedDealId}`;
    const scenarioCode = fixture?.scenarioCode ?? 'CUSTOM_DEAL';
    const disposition: DemoDealFixtureV2['expectedBooksDisposition'] =
      fixture?.expectedBooksDisposition ?? 'CREATE_BOOKS_SO';

    if (disposition === 'INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER' && execute) {
      const precheck = await customerSync.syncCustomer({
        crmAccountId,
        crmContactId,
        currency: 'AED',
        dryRun: true,
        correlationId,
      });
      if (precheck.outcome === 'DRY_RUN_CREATE_PLANNED') {
        return {
          mode: 'EXECUTED',
          dealKey,
          scenarioCode,
          crmDealId: resolvedDealId!,
          disposition,
          customerSyncOutcome: 'BLOCKED_REQUIRES_AMBIGUOUS_BOOKS_CANDIDATES',
          salesOrderOutcome: 'SKIPPED_BY_SCENARIO_DESIGN',
          scheduleOutcome: null,
          signingInvoiceOutcome: null,
          dueProcessResults: [],
          blockerReason:
            'S13 requires matching Zoho Books candidate contacts before live customer sync so Emerald Energy Engineering is never auto-created as a normal SYNCED customer.',
        };
      }
    }

    const customerRes = await customerSync.syncCustomer({
      crmAccountId,
      crmContactId,
      currency: 'AED',
      dryRun: !execute,
      correlationId,
    });

    if (
      disposition === 'PENDING_NO_SO' ||
      disposition === 'INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER'
    ) {
      return {
        mode: execute ? 'EXECUTED' : 'DRY_RUN',
        dealKey,
        scenarioCode,
        crmDealId: resolvedDealId!,
        disposition,
        customerSyncOutcome: customerRes.outcome,
        salesOrderOutcome: 'SKIPPED_BY_SCENARIO_DESIGN',
        scheduleOutcome: null,
        signingInvoiceOutcome: null,
        dueProcessResults: [],
        blockerReason:
          disposition === 'PENDING_NO_SO'
            ? 'S01 intentionally leaves Closed Won deal staged without Sales Order.'
            : 'S13 intentionally preserves ambiguous/manual customer match resolution without SO creation.',
      };
    }

    const soRes = await salesOrderSync.syncSalesOrder({
      crmDealId: resolvedDealId!,
      vatRate: '5.00',
      taxMode,
      dryRun: !execute,
      ensureDemoMapping: false,
      correlationId,
    });

    if (
      disposition === 'INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT' ||
      (soRes.outcome !== 'CREATED' &&
        soRes.outcome !== 'EXISTING_MAPPING' &&
        soRes.outcome !== 'DRY_RUN_CREATE_PLANNED')
    ) {
      return {
        mode: execute ? 'EXECUTED' : 'DRY_RUN',
        dealKey,
        scenarioCode,
        crmDealId: resolvedDealId!,
        disposition,
        customerSyncOutcome: customerRes.outcome,
        salesOrderOutcome: soRes.outcome,
        scheduleOutcome: null,
        signingInvoiceOutcome: null,
        dueProcessResults: [],
        blockerReason: soRes.blockerReason ?? soRes.failureReason,
      };
    }

    let scheduleOutcome: string | null = null;
    if (execute) {
      const schedRes = await milestoneInvoice.scheduleMilestonesOnly({
        crmDealId: resolvedDealId!,
        deferPastDueAutoDispatch: true,
        correlationId,
      });
      scheduleOutcome = schedRes.outcome;
    }

    let signingInvoiceOutcome: string | null = null;
    if (options.issueSigning) {
      const signRes = await milestoneInvoice.issueMilestoneInvoice({
        crmDealId: resolvedDealId!,
        milestoneType: 'SIGNING',
        dryRun: !execute,
        deferPastDueAutoDispatch: true,
        correlationId,
      });
      signingInvoiceOutcome = signRes.outcome;
    }

    const dueProcessResults: Array<{ milestoneType: string; outcome: string }> = [];
    if (options.processDueForDeal) {
      const dueRes = await milestoneInvoice.processDueScheduledInvoices({
        crmDealId: resolvedDealId!,
        dryRun: !execute,
        correlationId,
      });
      for (const r of dueRes.results) {
        dueProcessResults.push({ milestoneType: r.milestoneType, outcome: r.outcome });
      }
    }

    return {
      mode: execute ? 'EXECUTED' : 'DRY_RUN',
      dealKey,
      scenarioCode,
      crmDealId: resolvedDealId!,
      disposition,
      customerSyncOutcome: customerRes.outcome,
      salesOrderOutcome: soRes.outcome,
      scheduleOutcome,
      signingInvoiceOutcome,
      dueProcessResults,
    };
  }

  async function syncAllEligibleCustomers(options: {
    execute?: boolean;
    correlationId?: string;
  } = {}) {
    const execute = Boolean(options.execute);
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const results: Array<{
      customerKey: string;
      accountName: string;
      crmAccountId: string | null;
      outcome: string;
    }> = [];

    for (const c of DEMO_CUSTOMERS_V2) {
      const accSearch = await crm.searchModuleRecords(
        'Accounts',
        `(Account_Name:equals:${c.accountName})`,
        { correlationId }
      );
      const matchedAcc = accSearch.data.records.find((r) => r.Account_Name === c.accountName);
      if (!matchedAcc?.id) {
        results.push({
          customerKey: c.key,
          accountName: c.accountName,
          crmAccountId: null,
          outcome: 'MISSING_CRM_ACCOUNT',
        });
        continue;
      }

      const conSearch = await crm.searchModuleRecords(
        'Contacts',
        `(Email:equals:${c.contactEmail})`,
        { correlationId }
      );
      const matchedCon = conSearch.data.records.find((r) => r.Email === c.contactEmail);

      assertNotPreservedProductionAccountId(matchedAcc.id);
      assertNotPreservedProductionContactId(matchedCon?.id);

      if (c.key === 'cust-v2-13' && execute) {
        const precheck = await customerSync.syncCustomer({
          crmAccountId: matchedAcc.id,
          crmContactId: matchedCon?.id ?? null,
          currency: 'AED',
          dryRun: true,
          correlationId,
        });
        if (precheck.outcome === 'DRY_RUN_CREATE_PLANNED') {
          results.push({
            customerKey: c.key,
            accountName: c.accountName,
            crmAccountId: matchedAcc.id,
            outcome: 'BLOCKED_REQUIRES_AMBIGUOUS_BOOKS_CANDIDATES',
          });
          continue;
        }
      }

      const syncRes = await customerSync.syncCustomer({
        crmAccountId: matchedAcc.id,
        crmContactId: matchedCon?.id ?? null,
        currency: 'AED',
        dryRun: !execute,
        correlationId,
      });
      results.push({
        customerKey: c.key,
        accountName: c.accountName,
        crmAccountId: matchedAcc.id,
        outcome: syncRes.outcome,
      });
    }

    return {
      mode: execute ? 'EXECUTED' : 'DRY_RUN',
      totalCustomers: DEMO_CUSTOMERS_V2.length,
      results,
    };
  }

  return {
    syncProductMappings,
    syncAllEligibleCustomers,
    runPerDeal,
  };
}

export const demoDatasetV2Workflow = createDemoDatasetV2Workflow();
