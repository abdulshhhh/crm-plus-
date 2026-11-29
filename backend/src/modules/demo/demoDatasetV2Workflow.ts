import crypto from 'node:crypto';
import { Prisma, type ProductMapping } from '@prisma/client';
import { prisma } from '../../lib/prisma';
import { createBooksClient } from '../books/booksClient';
import { createCrmClient } from '../crm/crmClient';
import { customerSyncService } from '../customers/customerSyncService';
import {
  calculateMilestoneSchedule,
  roundCurrency,
  toDecimal,
  type TaxModeValue,
} from '../finance/financialCalculator';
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

export interface V2ScenarioAuditEntry {
  scenarioNumber: number;
  scenarioCode: string;
  dealKey: string;
  dealName: string;
  crmDealId: string | null;
  disposition: DemoDealFixtureV2['expectedBooksDisposition'];
  customerMappingOutcome: string;
  productMappingOutcome: string;
  salesOrderOutcome: string;
  milestoneScheduleOutcome: string;
  requiresManualAction: boolean;
  manualActionReasons: string[];
  isPastDueScenario: boolean;
  pastDueMilestones: string[];
  goLiveDate: string;
  milestonePreview: {
    pastDueMilestones: string[];
    futureMilestones: string[];
    signingDryRunOutcome: string | null;
    dueProcessDryRunResults: Array<{ milestoneType: string; outcome: string }>;
  };
  blockers: string[];
  errors: string[];
}

export interface V2BatchAuditReport {
  mode: 'DRY_RUN_AUDIT';
  strictDryRun: true;
  mutationsPerformed: 0;
  generatedAt: string;
  correlationId: string;
  taxMode: TaxModeValue;
  preservedDemoRecords: {
    originalDemo: typeof PRESERVED_LIVE_DEMO_RECORDS;
    dualInvoiceDemo: typeof PRESERVED_DUAL_INVOICE_DEMO_RECORDS;
  };
  totals: {
    totalScenarios: number;
    byDisposition: Record<string, number>;
    byCustomerMappingOutcome: Record<string, number>;
    byProductMappingOutcome: Record<string, number>;
    bySalesOrderOutcome: Record<string, number>;
    byMilestoneScheduleOutcome: Record<string, number>;
    manualActionRequiredCount: number;
    manualActionScenarioCodes: string[];
    pastDueScenarioCount: number;
    pastDueScenarioCodes: string[];
    scenariosWithBlockersCount: number;
    scenariosWithErrorsCount: number;
  };
  productMappingAudit: {
    mode: 'DRY_RUN' | 'EXECUTED';
    operations: V2MappingOperation[];
  };
  scenarios: V2ScenarioAuditEntry[];
}

function incrementAuditCounter(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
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
  now?: () => Date;
} = {}) {
  const books = deps.books ?? createBooksClient();
  const crm = deps.crm ?? createCrmClient();
  const mappingRepo = deps.mappingRepo ?? prismaProductMappingRepository;
  const customerSync = deps.customerSync ?? customerSyncService;
  const salesOrderSync = deps.salesOrderSync ?? salesOrderSyncService;
  const milestoneInvoice = deps.milestoneInvoice ?? milestoneInvoiceService;
  const now = deps.now ?? (() => new Date());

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

  async function auditAllScenarios(options: {
    taxMode?: TaxModeValue;
    correlationId?: string;
  } = {}): Promise<V2BatchAuditReport> {
    const taxMode: TaxModeValue = options.taxMode ?? 'DEMO_SIMULATED_VAT';
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const currentNow = now();
    const currentNowMs = currentNow.getTime();

    const customerByKey = new Map(DEMO_CUSTOMERS_V2.map((c) => [c.key, c]));
    const productByKey = new Map(DEMO_PRODUCTS_V2.map((p) => [p.key, p]));

    const productMappingAudit = await syncProductMappings({
      execute: false,
      correlationId,
    });
    const mappingByProductKey = new Map(
      productMappingAudit.operations.map((op) => [op.productKey, op])
    );

    const byDisposition: Record<string, number> = {};
    const byCustomerMappingOutcome: Record<string, number> = {};
    const byProductMappingOutcome: Record<string, number> = {};
    const bySalesOrderOutcome: Record<string, number> = {};
    const byMilestoneScheduleOutcome: Record<string, number> = {};
    const manualActionScenarioCodes: string[] = [];
    const pastDueScenarioCodes: string[] = [];
    let scenariosWithBlockersCount = 0;
    let scenariosWithErrorsCount = 0;

    const scenarios: V2ScenarioAuditEntry[] = [];

    for (const fixture of DEMO_DEALS_V2) {
      const blockers: string[] = [];
      const errors: string[] = [];
      const manualActionReasons: string[] = [];

      const mappingOp = mappingByProductKey.get(fixture.productKey);
      const productFixture = productByKey.get(fixture.productKey);
      const customerFixture = customerByKey.get(fixture.customerKey);

      const productMappingOutcome = mappingOp?.action ?? 'MISSING_PRODUCT_FIXTURE';
      if (!productFixture) {
        errors.push(`Unknown productKey "${fixture.productKey}" on ${fixture.scenarioCode}.`);
      } else if (mappingOp?.action === 'PRICE_MISMATCH_BLOCKED') {
        blockers.push(mappingOp.details);
      }

      const parsedGoLiveDate = new Date(fixture.goLiveDate);
      const schedule = calculateMilestoneSchedule({
        subtotalAmount: String(fixture.amountSubtotalAed),
        vatRate: '5.00',
        taxMode,
        ...(Number.isNaN(parsedGoLiveDate.getTime()) ? {} : { goLiveDate: parsedGoLiveDate }),
        milestones: [
          { milestoneType: 'SIGNING', label: 'Signing Milestone (50%)', percentage: '50' },
          {
            milestoneType: 'GO_LIVE',
            label: 'Go-live Milestone (30%)',
            percentage: '30',
            dueDaysAfterGoLive: 0,
          },
          {
            milestoneType: 'FINAL',
            label: 'Final Milestone — 90 Days Post Go-live (20%)',
            percentage: '20',
            dueDaysAfterGoLive: 90,
          },
        ],
      });

      const pastDueMilestones = schedule.milestones
        .filter(
          (m) =>
            (m.milestoneType === 'GO_LIVE' || m.milestoneType === 'FINAL') &&
            m.dueDate !== null &&
            m.dueDate.getTime() <= currentNowMs
        )
        .map((m) => m.milestoneType);
      const futureMilestones = schedule.milestones
        .filter(
          (m) =>
            (m.milestoneType === 'GO_LIVE' || m.milestoneType === 'FINAL') &&
            m.dueDate !== null &&
            m.dueDate.getTime() > currentNowMs
        )
        .map((m) => m.milestoneType);
      const isPastDueScenario = pastDueMilestones.length > 0;
      if (isPastDueScenario) {
        manualActionReasons.push(
          `Past-due milestone(s) (${pastDueMilestones.join(', ')}) deferred under manualExecutionOnly=true; requires explicit per-deal execution.`
        );
      }

      let crmDealId: string | null = null;
      let crmAccountId: string | undefined;
      let crmContactId: string | undefined;
      let customerMappingOutcome = 'CRM_RECORD_NOT_SEEDED';
      let salesOrderOutcome = 'NOT_EVALUATED';
      let milestoneScheduleOutcome = 'NOT_EVALUATED';
      let signingDryRunOutcome: string | null = null;
      let dueProcessDryRunResults: Array<{ milestoneType: string; outcome: string }> = [];

      try {
        const dealSearch = await crm.searchModuleRecords(
          'Deals',
          `(Deal_Name:equals:${fixture.dealName})`,
          { correlationId }
        );
        const matchedDeal = dealSearch.data.records.find(
          (r) => r.Deal_Name === fixture.dealName
        );

        if (matchedDeal?.id) {
          crmDealId = matchedDeal.id;
          assertNotPreservedProductionDealId(crmDealId);
          const crmDeal = (await crm.getRecordById('Deals', crmDealId, { correlationId })).data;
          const accRef = crmDeal?.Account_Name as { id?: string } | null | undefined;
          const conRef = crmDeal?.Contact_Name as { id?: string } | null | undefined;
          crmAccountId = accRef?.id ? String(accRef.id) : undefined;
          crmContactId = conRef?.id ? String(conRef.id) : undefined;
          if (!crmAccountId) {
            blockers.push(`CRM Deal ${crmDealId} has no Account_Name lookup.`);
          }
        } else {
          blockers.push(
            `CRM Deal "${fixture.dealName}" not found in Zoho CRM; run seedDemoDatasetV2 --execute first.`
          );
          if (customerFixture) {
            const accSearch = await crm.searchModuleRecords(
              'Accounts',
              `(Account_Name:equals:${customerFixture.accountName})`,
              { correlationId }
            );
            const matchedAcc = accSearch.data.records.find(
              (r) => r.Account_Name === customerFixture.accountName
            );
            crmAccountId = matchedAcc?.id;
            if (crmAccountId) {
              const conSearch = await crm.searchModuleRecords(
                'Contacts',
                `(Email:equals:${customerFixture.contactEmail})`,
                { correlationId }
              );
              const matchedCon = conSearch.data.records.find(
                (r) => r.Email === customerFixture.contactEmail
              );
              crmContactId = matchedCon?.id;
            }
          }
        }

        if (crmAccountId) {
          assertNotPreservedProductionAccountId(crmAccountId);
          assertNotPreservedProductionContactId(crmContactId);
          const customerRes = await customerSync.syncCustomer({
            crmAccountId,
            crmContactId: crmContactId ?? null,
            currency: 'AED',
            dryRun: true,
            correlationId,
          });
          customerMappingOutcome = customerRes.outcome;
          if (customerRes.failureReason) {
            blockers.push(customerRes.failureReason);
          }
        }

        if (fixture.expectedBooksDisposition === 'PENDING_NO_SO') {
          salesOrderOutcome = 'SKIPPED_BY_SCENARIO_DESIGN';
          milestoneScheduleOutcome = 'SKIPPED_NO_SALES_ORDER';
        } else if (
          fixture.expectedBooksDisposition === 'INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER'
        ) {
          salesOrderOutcome = 'SKIPPED_BY_SCENARIO_DESIGN';
          milestoneScheduleOutcome = 'BLOCKED_CUSTOMER_AMBIGUITY';
          if (
            customerMappingOutcome === 'AMBIGUOUS_MANUAL_RESOLUTION' ||
            customerMappingOutcome === 'CANDIDATE_MATCH_MANUAL_RESOLUTION'
          ) {
            manualActionReasons.push(
              `Ambiguous customer match preserved (${customerMappingOutcome}); manual resolution required.`
            );
          } else if (
            customerMappingOutcome === 'CREATED' ||
            customerMappingOutcome === 'EXISTING_MAPPING' ||
            customerMappingOutcome === 'MATCHED_BY_TAX_ID'
          ) {
            errors.push(
              `Safeguard violation: S13 resolved as normal customer (${customerMappingOutcome}) instead of AMBIGUOUS_MANUAL_RESOLUTION.`
            );
          } else if (customerMappingOutcome === 'DRY_RUN_CREATE_PLANNED') {
            blockers.push(
              'S13 requires duplicate Emerald Energy Engineering contacts in Zoho Books so customer sync resolves to AMBIGUOUS_MANUAL_RESOLUTION instead of DRY_RUN_CREATE_PLANNED.'
            );
            manualActionReasons.push(
              'Pre-seed 2 duplicate Emerald Energy Engineering contacts in Zoho Books for S13 manual resolution.'
            );
          } else {
            manualActionReasons.push(
              'S13 requires seeded CRM Account + duplicate Books contacts for AMBIGUOUS_MANUAL_RESOLUTION.'
            );
          }
        } else if (
          fixture.expectedBooksDisposition === 'INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT'
        ) {
          if (productMappingOutcome !== 'INTENTIONALLY_UNMAPPED') {
            errors.push(
              `Safeguard violation: S14 product ${productFixture?.productCode ?? fixture.productKey} expected INTENTIONALLY_UNMAPPED, got ${productMappingOutcome}.`
            );
          }
          manualActionReasons.push(
            `Unmapped product ${productFixture?.productCode ?? fixture.productKey} requires manual ProductMapping.`
          );
          if (crmDealId) {
            const soRes = await salesOrderSync.syncSalesOrder({
              crmDealId,
              vatRate: '5.00',
              taxMode,
              dryRun: true,
              ensureDemoMapping: false,
              correlationId,
            });
            if (
              soRes.outcome === 'CREATED' ||
              soRes.outcome === 'EXISTING_MAPPING' ||
              soRes.outcome === 'DRY_RUN_CREATE_PLANNED'
            ) {
              errors.push(
                `Safeguard violation: S14 must remain blocked for unmapped product, got Sales Order outcome ${soRes.outcome}.`
              );
              salesOrderOutcome = soRes.outcome;
            } else {
              if (soRes.blockerReason ?? soRes.failureReason) {
                blockers.push(String(soRes.blockerReason ?? soRes.failureReason));
              }
              salesOrderOutcome =
                soRes.outcome === 'BLOCKED_PRECONDITION' &&
                productMappingOutcome === 'INTENTIONALLY_UNMAPPED'
                  ? 'BLOCKED_PRODUCT_MAPPING'
                  : soRes.outcome;
            }
          } else {
            salesOrderOutcome = 'BLOCKED_PRODUCT_MAPPING';
          }
          milestoneScheduleOutcome = 'BLOCKED_UNMAPPED_PRODUCT';
        } else if (crmDealId) {
          const soRes = await salesOrderSync.syncSalesOrder({
            crmDealId,
            vatRate: '5.00',
            taxMode,
            dryRun: true,
            ensureDemoMapping: false,
            correlationId,
          });
          salesOrderOutcome = soRes.outcome;
          if (
            soRes.outcome !== 'EXISTING_MAPPING' &&
            soRes.outcome !== 'DRY_RUN_CREATE_PLANNED'
          ) {
            blockers.push(
              soRes.blockerReason ?? soRes.failureReason ?? `Sales Order dry-run blocked (${soRes.outcome}).`
            );
            milestoneScheduleOutcome = isPastDueScenario
              ? 'MANUAL_EXECUTION_ONLY_PAST_DUE'
              : 'BLOCKED_PRECONDITION';
          } else if (soRes.outcome === 'EXISTING_MAPPING') {
            const signRes = await milestoneInvoice.issueMilestoneInvoice({
              crmDealId,
              milestoneType: 'SIGNING',
              dryRun: true,
              deferPastDueAutoDispatch: true,
              correlationId,
            });
            signingDryRunOutcome = signRes.outcome;
            const dueRes = await milestoneInvoice.processDueScheduledInvoices({
              crmDealId,
              dryRun: true,
              correlationId,
            });
            dueProcessDryRunResults = dueRes.results.map((r) => ({
              milestoneType: r.milestoneType,
              outcome: r.outcome,
            }));
            milestoneScheduleOutcome = isPastDueScenario
              ? 'MANUAL_EXECUTION_ONLY_PAST_DUE'
              : dueProcessDryRunResults.length > 0
                ? 'DUE_INVOICES_DRY_RUN_READY'
                : `SIGNING_${signRes.outcome}`;
          } else {
            milestoneScheduleOutcome = isPastDueScenario
              ? 'MANUAL_EXECUTION_ONLY_PAST_DUE'
              : 'FUTURE_SCHEDULE_PLANNED';
          }
        } else {
          salesOrderOutcome = 'CRM_DEAL_NOT_SEEDED';
          milestoneScheduleOutcome = isPastDueScenario
            ? 'MANUAL_EXECUTION_ONLY_PAST_DUE'
            : 'CRM_DEAL_NOT_SEEDED';
        }

        if (fixture.scenarioCode === 'S15_FAILED_SYNC_MANUAL_RETRY') {
          manualActionReasons.push(
            'Scenario S15 verifies operator manual retry of FAILED IntegrationEvent.'
          );
        }
        if (
          blockers.length > 0 &&
          fixture.expectedBooksDisposition !== 'INTENTIONALLY_BLOCKED_AMBIGUOUS_CUSTOMER' &&
          fixture.expectedBooksDisposition !== 'INTENTIONALLY_BLOCKED_UNMAPPED_PRODUCT'
        ) {
          manualActionReasons.push(`Dry-run preconditions/blockers require operator step (${blockers.length}).`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(msg);
        manualActionReasons.push(`Audit inspection error: ${msg}`);
      }

      const requiresManualAction = manualActionReasons.length > 0 || errors.length > 0;

      incrementAuditCounter(byDisposition, fixture.expectedBooksDisposition);
      incrementAuditCounter(byCustomerMappingOutcome, customerMappingOutcome);
      incrementAuditCounter(byProductMappingOutcome, productMappingOutcome);
      incrementAuditCounter(bySalesOrderOutcome, salesOrderOutcome);
      incrementAuditCounter(byMilestoneScheduleOutcome, milestoneScheduleOutcome);

      if (requiresManualAction) manualActionScenarioCodes.push(fixture.scenarioCode);
      if (isPastDueScenario) pastDueScenarioCodes.push(fixture.scenarioCode);
      if (blockers.length > 0) scenariosWithBlockersCount += 1;
      if (errors.length > 0) scenariosWithErrorsCount += 1;

      scenarios.push({
        scenarioNumber: fixture.scenarioNumber,
        scenarioCode: fixture.scenarioCode,
        dealKey: fixture.dealKey,
        dealName: fixture.dealName,
        crmDealId,
        disposition: fixture.expectedBooksDisposition,
        customerMappingOutcome,
        productMappingOutcome,
        salesOrderOutcome,
        milestoneScheduleOutcome,
        requiresManualAction,
        manualActionReasons,
        isPastDueScenario,
        pastDueMilestones,
        goLiveDate: fixture.goLiveDate,
        milestonePreview: {
          pastDueMilestones,
          futureMilestones,
          signingDryRunOutcome,
          dueProcessDryRunResults,
        },
        blockers,
        errors,
      });
    }

    return {
      mode: 'DRY_RUN_AUDIT',
      strictDryRun: true,
      mutationsPerformed: 0,
      generatedAt: currentNow.toISOString(),
      correlationId,
      taxMode,
      preservedDemoRecords: {
        originalDemo: PRESERVED_LIVE_DEMO_RECORDS,
        dualInvoiceDemo: PRESERVED_DUAL_INVOICE_DEMO_RECORDS,
      },
      totals: {
        totalScenarios: scenarios.length,
        byDisposition,
        byCustomerMappingOutcome,
        byProductMappingOutcome,
        bySalesOrderOutcome,
        byMilestoneScheduleOutcome,
        manualActionRequiredCount: manualActionScenarioCodes.length,
        manualActionScenarioCodes,
        pastDueScenarioCount: pastDueScenarioCodes.length,
        pastDueScenarioCodes,
        scenariosWithBlockersCount,
        scenariosWithErrorsCount,
      },
      productMappingAudit,
      scenarios,
    };
  }

  return {
    syncProductMappings,
    syncAllEligibleCustomers,
    runPerDeal,
    auditAllScenarios,
  };
}

export const demoDatasetV2Workflow = createDemoDatasetV2Workflow();
