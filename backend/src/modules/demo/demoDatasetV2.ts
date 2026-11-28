import crypto from 'node:crypto';
import {
  createCrmClient,
  type CrmFieldMetadata,
  type CrmModuleName,
  type CrmRecord,
} from '../crm/crmClient';
import {
  DEMO_ACCOUNT_NAME,
  DEMO_PRODUCT_CODE,
  type DemoSeederCrmClient,
} from './demoSeeder';

export const DEMO_DATASET_V2_MARKER = 'COMPLYANCE_DEMO_SEED_V2';

export const PRESERVED_LIVE_DEMO_RECORDS = {
  customerName: DEMO_ACCOUNT_NAME,
  crmAccountId: '8626000000266001',
  crmContactId: '8626000000267001',
  crmDealId: '8626000000268001',
  crmProductCode: DEMO_PRODUCT_CODE,
  zohoContactId: '12406000000009002',
  zohoItemId: '12406000000006149',
  zohoSalesOrderId: '12406000000006171',
  zohoSalesOrderNumber: 'SO-00001',
  zohoSigningInvoiceId: '12406000000006180',
  zohoSigningInvoiceNumber: 'INV-000001',
  zohoPaymentId: '12406000000006195',
} as const;

export type ScenarioExecutionTrack =
  | 'PRESERVED_LIVE_DEMO'
  | 'CRM_FIXTURE_AND_BOOKS_WORKFLOW'
  | 'CRM_FIXTURE_MANUAL_EXCEPTION'
  | 'WEBHOOK_AND_SIMULATED_VERIFICATION';

export interface DemoCustomerFixtureV2 {
  key: string;
  accountName: string;
  billingCity: string;
  billingCountry: string;
  contactFirstName: string;
  contactLastName: string;
  contactEmail: string;
  contactPhone: string;
  trnOptional: string | null;
}

export interface DemoProductFixtureV2 {
  key: string;
  productCode: string;
  productName: string;
  unitPrice: number;
  mappedBooksItemId: string | null;
  requiresManualMapping?: boolean;
}

export interface DemoDealFixtureV2 {
  scenarioNumber: number;
  scenarioCode: string;
  scenarioName: string;
  executionTrack: ScenarioExecutionTrack;
  isSimulatedLocalScenario: boolean;
  dealKey: string;
  dealName: string;
  customerKey: string;
  productKey: string;
  stage: 'Closed Won' | 'Negotiation/Review';
  amountSubtotalAed: number;
  closingDate: string;
  goLiveDate: string;
  expectedBehavior: string;
  booksWorkflowPlan: string;
}

export const DEMO_CUSTOMERS_V2: DemoCustomerFixtureV2[] = [
  {
    key: 'cust-v2-01',
    accountName: 'Crescent Dune Logistics LLC',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Tariq',
    contactLastName: 'Almansoor',
    contactEmail: 'tariq.v2-01@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0201',
    trnOptional: '100490000100001',
  },
  {
    key: 'cust-v2-02',
    accountName: 'Palm Horizon Retail Group',
    billingCity: 'Abu Dhabi',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Nadia',
    contactLastName: 'Haddad',
    contactEmail: 'nadia.v2-02@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0202',
    trnOptional: '100490000100002',
  },
  {
    key: 'cust-v2-03',
    accountName: 'Albatross Maritime Services FZCO',
    billingCity: 'Jebel Ali',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Rami',
    contactLastName: 'Khoury',
    contactEmail: 'rami.v2-03@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0203',
    trnOptional: '100490000100003',
  },
  {
    key: 'cust-v2-04',
    accountName: 'Oasis Grid Infrastructure PJSC',
    billingCity: 'Sharjah',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Layla',
    contactLastName: 'Farooq',
    contactEmail: 'layla.v2-04@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0204',
    trnOptional: '100490000100004',
  },
  {
    key: 'cust-v2-05',
    accountName: 'Falcon Crest Healthcare Solutions',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Omar',
    contactLastName: 'Zayed',
    contactEmail: 'omar.v2-05@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0205',
    trnOptional: '100490000100005',
  },
  {
    key: 'cust-v2-06',
    accountName: 'Red Sand Hospitality Holdings',
    billingCity: 'Ras Al Khaimah',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Samira',
    contactLastName: 'Darwish',
    contactEmail: 'samira.v2-06@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0206',
    trnOptional: null,
  },
  {
    key: 'cust-v2-07',
    accountName: 'Cedar Peak FinTech Advisors',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Karim',
    contactLastName: 'Nasr',
    contactEmail: 'karim.v2-07@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0207',
    trnOptional: '100490000100007',
  },
  {
    key: 'cust-v2-08',
    accountName: 'Pearl Harbor Manufacturing Co',
    billingCity: 'Abu Dhabi',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Hana',
    contactLastName: 'Siddiqui',
    contactEmail: 'hana.v2-08@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0208',
    trnOptional: '100490000100008',
  },
  {
    key: 'cust-v2-09',
    accountName: 'Skyline PropTech Operations',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Zaid',
    contactLastName: 'Mahmoud',
    contactEmail: 'zaid.v2-09@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0209',
    trnOptional: '100490000100009',
  },
  {
    key: 'cust-v2-10',
    accountName: 'Mirage Cloud Telecom LLC',
    billingCity: 'Ajman',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Reem',
    contactLastName: 'Sabbagh',
    contactEmail: 'reem.v2-10@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0210',
    trnOptional: '100490000100010',
  },
  {
    key: 'cust-v2-11',
    accountName: 'Amber Freight & Customs FZ-LLC',
    billingCity: 'Fujairah',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Bilal',
    contactLastName: 'Qureshi',
    contactEmail: 'bilal.v2-11@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0211',
    trnOptional: null,
  },
  {
    key: 'cust-v2-12',
    accountName: 'Northstar Cold Chain Partners',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Dina',
    contactLastName: 'Tawfik',
    contactEmail: 'dina.v2-12@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0212',
    trnOptional: '100490000100012',
  },
  {
    key: 'cust-v2-13',
    accountName: 'Emerald Energy Engineering',
    billingCity: 'Abu Dhabi',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Yousef',
    contactLastName: 'Rahman',
    contactEmail: 'yousef.v2-13@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0213',
    trnOptional: null,
  },
  {
    key: 'cust-v2-14',
    accountName: 'Gulf Meridian Aviation Supply',
    billingCity: 'Dubai',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Maya',
    contactLastName: 'Barakat',
    contactEmail: 'maya.v2-14@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0214',
    trnOptional: '100490000100014',
  },
  {
    key: 'cust-v2-15',
    accountName: 'Silverline Ports & Terminals',
    billingCity: 'Abu Dhabi',
    billingCountry: 'United Arab Emirates',
    contactFirstName: 'Faisal',
    contactLastName: 'Saleh',
    contactEmail: 'faisal.v2-15@fictional-comply-demo.invalid',
    contactPhone: '+971-50-000-0215',
    trnOptional: '100490000100015',
  },
];

export const DEMO_PRODUCTS_V2: DemoProductFixtureV2[] = [
  {
    key: 'prod-erp-mapped',
    productCode: DEMO_PRODUCT_CODE,
    productName: 'ERP Implementation Services',
    unitPrice: 120000,
    mappedBooksItemId: PRESERVED_LIVE_DEMO_RECORDS.zohoItemId,
  },
  {
    key: 'prod-unmapped-014',
    productCode: 'COMPLY-UNMAPPED-V2-014',
    productName: 'Custom Legacy Data Migration (Unmapped)',
    unitPrice: 45000,
    mappedBooksItemId: null,
    requiresManualMapping: true,
  },
];

export const DEMO_DEALS_V2: DemoDealFixtureV2[] = [
  {
    scenarioNumber: 1,
    scenarioCode: 'S01_CLOSED_WON_NO_SO',
    scenarioName: 'Closed Won deal with no Sales Order yet',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-01',
    dealName: 'Crescent Dune ERP Core — Phase 1 [S01]',
    customerKey: 'cust-v2-01',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 80000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-01-15T09:00:00+04:00',
    expectedBehavior: 'CRM Closed Won deal staged with Integration_Status=pending; 0 Sales Orders until sync runs.',
    booksWorkflowPlan: 'CRM fixture only; pending salesOrderSyncService execution.',
  },
  {
    scenarioNumber: 2,
    scenarioCode: 'S02_CLOSED_WON_WITH_SO',
    scenarioName: 'Closed Won deal with Sales Order created',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-02',
    dealName: 'Palm Horizon POS Rollout [S02]',
    customerKey: 'cust-v2-02',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 100000,
    closingDate: '2026-11-27',
    goLiveDate: '2027-01-20T09:00:00+04:00',
    expectedBehavior: 'Sales Order created in Zoho Books; milestones persisted; 0% invoiced, Integration_Status=synced.',
    booksWorkflowPlan: 'Requires customerSyncService + salesOrderSyncService.',
  },
  {
    scenarioNumber: 3,
    scenarioCode: 'S03_SIGNING_INVOICE_CREATED',
    scenarioName: 'Signing invoice created',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-03',
    dealName: 'Albatross Maritime Finance Suite [S03]',
    customerKey: 'cust-v2-03',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 120000,
    closingDate: '2026-11-26',
    goLiveDate: '2027-02-01T09:00:00+04:00',
    expectedBehavior: 'Signing 50% milestone invoice issued; Go-live & Final remain scheduled OutboxEvents.',
    booksWorkflowPlan: 'Requires SO sync + milestoneInvoiceService(SIGNING).',
  },
  {
    scenarioNumber: 4,
    scenarioCode: 'S04_PARTIALLY_INVOICED_DEAL',
    scenarioName: 'Partially invoiced deal',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-04',
    dealName: 'Oasis Grid Procurement ERP [S04]',
    customerKey: 'cust-v2-04',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 200000,
    closingDate: '2026-11-25',
    goLiveDate: '2027-02-10T09:00:00+04:00',
    expectedBehavior: 'Invoiced_Percentage = 50.00%, Uninvoiced_Amount = 50% of SO total.',
    booksWorkflowPlan: 'Requires SO sync + Signing invoice.',
  },
  {
    scenarioNumber: 5,
    scenarioCode: 'S05_FULLY_INVOICED_DEAL',
    scenarioName: 'Fully invoiced deal',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-05',
    dealName: 'Falcon Crest Billing Modernization [S05]',
    customerKey: 'cust-v2-05',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 150000,
    closingDate: '2026-08-01',
    goLiveDate: '2026-08-20T09:00:00+04:00',
    expectedBehavior: 'All 3 milestones (50/30/20) invoiced -> Invoiced_Percentage = 100.00%, Uninvoiced_Amount = 0.00.',
    booksWorkflowPlan: 'Simulated multi-milestone full invoicing schedule.',
  },
  {
    scenarioNumber: 6,
    scenarioCode: 'S06_PARTIALLY_PAID_INVOICE',
    scenarioName: 'Partially paid invoice',
    executionTrack: 'PRESERVED_LIVE_DEMO',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-06',
    dealName: 'Red Sand Treasury ERP [S06]',
    customerKey: 'cust-v2-06',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 120000,
    closingDate: '2026-11-28',
    goLiveDate: '2026-12-15T09:00:00+04:00',
    expectedBehavior: 'AED 20,000 collected against AED 63,000 signing invoice -> PARTIALLY_PAID, balance 43,000.00 (15.87%).',
    booksWorkflowPlan: 'Already verified live on Preserved Deal 8626000000268001 / INV-000001 / PAY-1 (12406000000006195).',
  },
  {
    scenarioNumber: 7,
    scenarioCode: 'S07_FULLY_PAID_INVOICE',
    scenarioName: 'Fully paid invoice',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-07',
    dealName: 'Cedar Peak Analytics Platform [S07]',
    customerKey: 'cust-v2-07',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 90000,
    closingDate: '2026-11-20',
    goLiveDate: '2027-01-10T09:00:00+04:00',
    expectedBehavior: 'Signing invoice paid in full -> Invoice.status = PAID, balanceDue = 0.00, Milestone = PAID.',
    booksWorkflowPlan: 'Requires SO + Signing invoice + full payment.',
  },
  {
    scenarioNumber: 8,
    scenarioCode: 'S08_MULTIPLE_INVOICES_ONE_DEAL',
    scenarioName: 'Multiple invoices against one deal',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-08',
    dealName: 'Pearl Harbor Plant Automation [S08]',
    customerKey: 'cust-v2-08',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 100000,
    closingDate: '2026-10-01',
    goLiveDate: '2026-11-01T09:00:00+04:00',
    expectedBehavior: 'Two invoices (Signing 50% + Go-live 30%) active under one SO -> 80.00% invoiced, Final 20% pending.',
    booksWorkflowPlan: 'Simulated multi-invoice deal graph.',
  },
  {
    scenarioNumber: 9,
    scenarioCode: 'S09_OVERDUE_INVOICE',
    scenarioName: 'Overdue invoice across aging buckets',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-09',
    dealName: 'Skyline PropTech Ledger [S09]',
    customerKey: 'cust-v2-09',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 110000,
    closingDate: '2026-08-15',
    goLiveDate: '2026-09-01T09:00:00+04:00',
    expectedBehavior: 'Unpaid overdue invoice balances enter exact 1-30 / 31-60 / 61-90 / 90+ aging buckets & Overdue_Amount.',
    booksWorkflowPlan: 'Simulated past-due invoice aging test.',
  },
  {
    scenarioNumber: 10,
    scenarioCode: 'S10_UPCOMING_MILESTONE_INVOICE',
    scenarioName: 'Upcoming milestone invoice',
    executionTrack: 'CRM_FIXTURE_AND_BOOKS_WORKFLOW',
    isSimulatedLocalScenario: false,
    dealKey: 'deal-v2-10',
    dealName: 'Mirage Cloud OSS Integration [S10]',
    customerKey: 'cust-v2-10',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 140000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-03-01T09:00:00+04:00',
    expectedBehavior: 'Go-live (2027-03-01) and Final (2027-05-30) stored in OutboxEvent; early execution returns BLOCKED_NOT_DUE.',
    booksWorkflowPlan: 'Persistent DB OutboxEvent schedule verified via processDueScheduledInvoices.',
  },
  {
    scenarioNumber: 11,
    scenarioCode: 'S11_VOIDED_INVOICE',
    scenarioName: 'Voided invoice',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-11',
    dealName: 'Amber Freight Customs EDI [S11]',
    customerKey: 'cust-v2-11',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 75000,
    closingDate: '2026-11-10',
    goLiveDate: '2027-01-05T09:00:00+04:00',
    expectedBehavior: 'Voided invoice sets InvoiceStatus.VOID, Milestone=VOID, excluded from totalInvoiced & collections aging.',
    booksWorkflowPlan: 'Verified via Books webhook / reverseSyncService & aging unit suite.',
  },
  {
    scenarioNumber: 12,
    scenarioCode: 'S12_DELETED_INVOICE',
    scenarioName: 'Deleted invoice',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-12',
    dealName: 'Northstar Warehouse WMS [S12]',
    customerKey: 'cust-v2-12',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 85000,
    closingDate: '2026-11-12',
    goLiveDate: '2027-01-12T09:00:00+04:00',
    expectedBehavior: '404 / code 1002 sets InvoiceStatus.DELETED; delayed non-delete webhooks cannot resurrect deleted invoice.',
    booksWorkflowPlan: 'Verified via reverseSyncService delete & non-resurrection tests.',
  },
  {
    scenarioNumber: 13,
    scenarioCode: 'S13_AMBIGUOUS_CUSTOMER_MATCH',
    scenarioName: 'Ambiguous customer match requiring manual resolution',
    executionTrack: 'CRM_FIXTURE_MANUAL_EXCEPTION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-13',
    dealName: 'Emerald Energy Duplicate Name Check [S13]',
    customerKey: 'cust-v2-13',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 95000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-02-15T09:00:00+04:00',
    expectedBehavior: 'Multiple Books contact candidates force CustomerMatchStatus.AMBIGUOUS + persisted CustomerMatchCandidate rows; no auto-create.',
    booksWorkflowPlan: 'Verified via customerSyncService ambiguity workflow.',
  },
  {
    scenarioNumber: 14,
    scenarioCode: 'S14_UNMAPPED_PRODUCT',
    scenarioName: 'Unmapped CRM product requiring manual mapping',
    executionTrack: 'CRM_FIXTURE_MANUAL_EXCEPTION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-14',
    dealName: 'Gulf Meridian Legacy Migration [S14]',
    customerKey: 'cust-v2-14',
    productKey: 'prod-unmapped-014',
    stage: 'Closed Won',
    amountSubtotalAed: 45000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-02-20T09:00:00+04:00',
    expectedBehavior: 'Deal linked to unmapped COMPLY-UNMAPPED-V2-014 is blocked cleanly without guessing a Books Item.',
    booksWorkflowPlan: 'Rejected before Books Sales Order POST with BLOCKED_UNMAPPED_ITEM.',
  },
  {
    scenarioNumber: 15,
    scenarioCode: 'S15_FAILED_SYNC_MANUAL_RETRY',
    scenarioName: 'Failed synchronization requiring manual retry',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-15',
    dealName: 'Silverline Terminal Dispatch [S15]',
    customerKey: 'cust-v2-15',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 130000,
    closingDate: '2026-11-18',
    goLiveDate: '2027-01-25T09:00:00+04:00',
    expectedBehavior: 'Failed IntegrationEvent exposes sanitized error and authorized POST /api/finance/events/:id/retry.',
    booksWorkflowPlan: 'Verified via dashboardService retry & reverseSync recovery.',
  },
  {
    scenarioNumber: 16,
    scenarioCode: 'S16_DUPLICATE_CLOSED_WON_EVENT',
    scenarioName: 'Duplicate Closed Won event',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-16',
    dealName: 'Crescent Dune Phase 2 Idempotency [S16]',
    customerKey: 'cust-v2-01',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 60000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-03-10T09:00:00+04:00',
    expectedBehavior: 'Concurrent or repeat Closed Won runs acquire pg_advisory_xact_lock + Outbox lease and create at most 1 SO.',
    booksWorkflowPlan: 'Verified via salesOrderSync concurrency & duplicate webhook deduplication.',
  },
  {
    scenarioNumber: 17,
    scenarioCode: 'S17_OUT_OF_ORDER_EVENT',
    scenarioName: 'Out-of-order event',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-17',
    dealName: 'Palm Horizon Out-of-Order Sync [S17]',
    customerKey: 'cust-v2-02',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 70000,
    closingDate: '2026-11-28',
    goLiveDate: '2027-03-15T09:00:00+04:00',
    expectedBehavior: 'Stale older webhooks marked STALE_EVENT without state regression; payment-before-invoice auto-fetches missing invoice.',
    booksWorkflowPlan: 'Verified via reverseSyncService stale & out-of-order tests.',
  },
  {
    scenarioNumber: 18,
    scenarioCode: 'S18_PAYMENT_ACROSS_MULTIPLE_INVOICES',
    scenarioName: 'Payment allocated across multiple invoices (incl. cross-deal)',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-18',
    dealName: 'Albatross Cross-Invoice Treasury [S18]',
    customerKey: 'cust-v2-03',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 160000,
    closingDate: '2026-11-22',
    goLiveDate: '2027-01-30T09:00:00+04:00',
    expectedBehavior: 'Single Zoho Payment allocated across two invoices (or two deals) splits PaymentAllocation accurately with zero double-counting.',
    booksWorkflowPlan: 'Verified via PaymentAllocation per-deal metric & aging math.',
  },
  {
    scenarioNumber: 19,
    scenarioCode: 'S19_PAYMENT_REVERSAL_OR_UNAPPLIED',
    scenarioName: 'Payment reversal or unapplied payment',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-19',
    dealName: 'Oasis Grid Payment Reversal [S19]',
    customerKey: 'cust-v2-04',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 115000,
    closingDate: '2026-11-19',
    goLiveDate: '2027-02-05T09:00:00+04:00',
    expectedBehavior: 'Voided/deleted/unapplied payment reverses allocation, sets VOID/UNAPPLIED, restores invoice balanceDue & CRM metrics.',
    booksWorkflowPlan: 'Verified via reverseSyncService reversal & unapply tests.',
  },
  {
    scenarioNumber: 20,
    scenarioCode: 'S20_HEALTHY_FULLY_SYNCHRONIZED_DEAL',
    scenarioName: 'Healthy fully synchronized deal',
    executionTrack: 'WEBHOOK_AND_SIMULATED_VERIFICATION',
    isSimulatedLocalScenario: true,
    dealKey: 'deal-v2-20',
    dealName: 'Falcon Crest Full-Cycle Settlement [S20]',
    customerKey: 'cust-v2-05',
    productKey: 'prod-erp-mapped',
    stage: 'Closed Won',
    amountSubtotalAed: 180000,
    closingDate: '2026-07-01',
    goLiveDate: '2026-08-01T09:00:00+04:00',
    expectedBehavior: 'SO open, 100% invoiced across 3 milestones, 100% collected, 0.00 unpaid/overdue, Integration_Status=synced.',
    booksWorkflowPlan: 'Verified via end-to-end financial graph & CRM metrics check.',
  },
];

export interface DatasetV2SeedOperation {
  entityKind: 'Account' | 'Contact' | 'Product' | 'Deal' | 'Deal/Product' | 'PreservedLiveDemo';
  fixtureKey: string;
  action: 'PRESERVED' | 'CREATE' | 'REUSE_EXISTING' | 'ASSOCIATE' | 'ALREADY_ASSOCIATED' | 'SIMULATED_ONLY_PLAN';
  crmId: string | null;
  details: string;
}

export interface DemoDatasetV2Report {
  mode: 'DRY_RUN' | 'EXECUTED' | 'OFFLINE_PLAN';
  marker: string;
  generatedAt: string;
  correlationId: string;
  preservedLiveRecords: typeof PRESERVED_LIVE_DEMO_RECORDS;
  counts: {
    preservedCustomers: number;
    v2FictionalCustomers: number;
    totalCustomersRepresented: number;
    v2Products: number;
    preservedDeals: number;
    v2Deals: number;
    totalDealsRepresented: number;
    scenariosCovered: number;
  };
  scenarios: Array<{
    scenarioNumber: number;
    scenarioCode: string;
    scenarioName: string;
    executionTrack: ScenarioExecutionTrack;
    isSimulatedLocalScenario: boolean;
    dealKey: string;
    dealName: string;
    customerName: string;
    crmDealId: string | null;
    expectedBehavior: string;
    booksWorkflowPlan: string;
  }>;
  operations: DatasetV2SeedOperation[];
}

function filterToMetadata(
  payload: Record<string, unknown>,
  metadata: CrmFieldMetadata[]
): Record<string, unknown> {
  const byName = new Map(metadata.map((m) => [m.apiName, m]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined) continue;
    const meta = byName.get(k);
    if (!meta || meta.readOnly) continue;
    out[k] = v;
  }
  return out;
}

export function createDemoDatasetV2Seeder(crm: DemoSeederCrmClient = createCrmClient()) {
  async function generateReport(
    options: {
      execute?: boolean;
      offline?: boolean;
      correlationId?: string;
    } = {}
  ): Promise<DemoDatasetV2Report> {
    const execute = Boolean(options.execute) && !options.offline;
    const correlationId = options.correlationId ?? crypto.randomUUID();
    const customerByKey = new Map(DEMO_CUSTOMERS_V2.map((c) => [c.key, c]));
    const productByKey = new Map(DEMO_PRODUCTS_V2.map((p) => [p.key, p]));
    const operations: DatasetV2SeedOperation[] = [
      {
        entityKind: 'PreservedLiveDemo',
        fixtureKey: 'preserved-demo-8626000000268001',
        action: 'PRESERVED',
        crmId: PRESERVED_LIVE_DEMO_RECORDS.crmDealId,
        details: `Preserved existing live demo Account (${PRESERVED_LIVE_DEMO_RECORDS.crmAccountId}), Deal (${PRESERVED_LIVE_DEMO_RECORDS.crmDealId}), SO-00001 (${PRESERVED_LIVE_DEMO_RECORDS.zohoSalesOrderId}), INV-000001 (${PRESERVED_LIVE_DEMO_RECORDS.zohoSigningInvoiceId}), PAY-1 (${PRESERVED_LIVE_DEMO_RECORDS.zohoPaymentId}) untouched.`,
      },
    ];

    const accountIdByKey = new Map<string, string | null>();
    const contactIdByKey = new Map<string, string | null>();
    const productIdByKey = new Map<string, string | null>();
    const dealIdByKey = new Map<string, string | null>();

    if (options.offline) {
      for (const c of DEMO_CUSTOMERS_V2) {
        operations.push({
          entityKind: 'Account',
          fixtureKey: c.key,
          action: 'CREATE',
          crmId: null,
          details: `Offline dry-run plan for ${c.accountName}`,
        });
      }
      for (const d of DEMO_DEALS_V2) {
        operations.push({
          entityKind: 'Deal',
          fixtureKey: d.dealKey,
          action: d.isSimulatedLocalScenario ? 'SIMULATED_ONLY_PLAN' : 'CREATE',
          crmId: null,
          details: `[${d.scenarioCode}] ${d.dealName} (${d.amountSubtotalAed} AED)`,
        });
      }
    } else {
      const modules: CrmModuleName[] = ['Accounts', 'Contacts', 'Products', 'Deals'];
      const [accMeta, conMeta, prodMeta, dealMeta] = (
        await Promise.all(modules.map((m) => crm.getModuleFieldsMetadata(m, { correlationId })))
      ).map((r) => r.data);

      // 1. Search-before-create Accounts & Contacts (strictly preserving DEMO_ACCOUNT_NAME)
      for (const c of DEMO_CUSTOMERS_V2) {
        if (c.accountName === DEMO_ACCOUNT_NAME) {
          throw new Error('V2 dataset must never overwrite Complyance Demo Technologies');
        }
        const existingAcc = await crm.searchModuleRecords(
          'Accounts',
          `(Account_Name:equals:${c.accountName})`,
          { correlationId }
        );
        const matchedAcc = existingAcc.data.records.find(
          (r: CrmRecord) =>
            r.Account_Name === c.accountName ||
            (typeof r.Description === 'string' && r.Description.includes(`${DEMO_DATASET_V2_MARKER}:${c.key}`))
        );

        let accountId = matchedAcc?.id ?? null;
        if (matchedAcc) {
          operations.push({
            entityKind: 'Account',
            fixtureKey: c.key,
            action: 'REUSE_EXISTING',
            crmId: accountId,
            details: `Reused CRM Account ${c.accountName}`,
          });
        } else {
          if (execute) {
            const accPayload = filterToMetadata(
              {
                Account_Name: c.accountName,
                Billing_City: c.billingCity,
                Billing_Country: c.billingCountry,
                Description: `Fictional UAE customer [${DEMO_DATASET_V2_MARKER}:${c.key}]`,
              },
              accMeta
            );
            const created = await crm.createModuleRecord('Accounts', accPayload, {
              correlationId,
              idempotencyKey: `${DEMO_DATASET_V2_MARKER}:${c.key}:account`,
            });
            accountId = created.data.id;
          }
          operations.push({
            entityKind: 'Account',
            fixtureKey: c.key,
            action: 'CREATE',
            crmId: accountId,
            details: `${c.accountName} (${c.billingCity})`,
          });
        }
        accountIdByKey.set(c.key, accountId);

        const existingCon = await crm.searchModuleRecords(
          'Contacts',
          `(Email:equals:${c.contactEmail})`,
          { correlationId }
        );
        const matchedCon = existingCon.data.records.find(
          (r: CrmRecord) => r.Email === c.contactEmail
        );
        let contactId = matchedCon?.id ?? null;
        if (matchedCon) {
          operations.push({
            entityKind: 'Contact',
            fixtureKey: c.key,
            action: 'REUSE_EXISTING',
            crmId: contactId,
            details: `Reused Contact ${c.contactEmail}`,
          });
        } else {
          if (execute) {
            const conPayload = filterToMetadata(
              {
                First_Name: c.contactFirstName,
                Last_Name: c.contactLastName,
                Email: c.contactEmail,
                Phone: c.contactPhone,
                ...(accountId ? { Account_Name: { id: accountId } } : {}),
                Description: `Fictional contact [${DEMO_DATASET_V2_MARKER}:${c.key}]`,
              },
              conMeta
            );
            const created = await crm.createModuleRecord('Contacts', conPayload, {
              correlationId,
              idempotencyKey: `${DEMO_DATASET_V2_MARKER}:${c.key}:contact`,
            });
            contactId = created.data.id;
          }
          operations.push({
            entityKind: 'Contact',
            fixtureKey: c.key,
            action: 'CREATE',
            crmId: contactId,
            details: `${c.contactFirstName} ${c.contactLastName} (${c.contactEmail})`,
          });
        }
        contactIdByKey.set(c.key, contactId);
      }

      // 2. Search-before-create Products
      for (const p of DEMO_PRODUCTS_V2) {
        const existingProd = await crm.searchModuleRecords(
          'Products',
          `(Product_Code:equals:${p.productCode})`,
          { correlationId }
        );
        const matchedProd = existingProd.data.records.find(
          (r: CrmRecord) => r.Product_Code === p.productCode
        );
        let productId = matchedProd?.id ?? null;
        if (matchedProd) {
          operations.push({
            entityKind: 'Product',
            fixtureKey: p.key,
            action: 'REUSE_EXISTING',
            crmId: productId,
            details: `Reused CRM Product ${p.productCode}`,
          });
        } else {
          if (execute) {
            const prodPayload = filterToMetadata(
              {
                Product_Name: p.productName,
                Product_Code: p.productCode,
                Unit_Price: p.unitPrice,
                Product_Active: true,
                Description: `Fictional demo product [${DEMO_DATASET_V2_MARKER}:${p.key}]`,
              },
              prodMeta
            );
            const created = await crm.createModuleRecord('Products', prodPayload, {
              correlationId,
              idempotencyKey: `${DEMO_DATASET_V2_MARKER}:${p.key}:product`,
            });
            productId = created.data.id;
          }
          operations.push({
            entityKind: 'Product',
            fixtureKey: p.key,
            action: 'CREATE',
            crmId: productId,
            details: `${p.productName} (${p.productCode})`,
          });
        }
        productIdByKey.set(p.key, productId);
      }

      // 3. Search-before-create 20 Scenario Deals
      for (const d of DEMO_DEALS_V2) {
        const existingDeal = await crm.searchModuleRecords(
          'Deals',
          `(Deal_Name:equals:${d.dealName})`,
          { correlationId }
        );
        const matchedDeal = existingDeal.data.records.find(
          (r: CrmRecord) => r.Deal_Name === d.dealName
        );
        let crmDealId = matchedDeal?.id ?? null;

        if (matchedDeal) {
          operations.push({
            entityKind: 'Deal',
            fixtureKey: d.dealKey,
            action: 'REUSE_EXISTING',
            crmId: crmDealId,
            details: `[${d.scenarioCode}] Reused CRM Deal ${d.dealName}`,
          });
        } else {
          if (execute) {
            const accId = accountIdByKey.get(d.customerKey);
            const conId = contactIdByKey.get(d.customerKey);
            const dealPayload = filterToMetadata(
              {
                Deal_Name: d.dealName,
                Stage: d.stage,
                Amount: d.amountSubtotalAed,
                Closing_Date: d.closingDate,
                Go_live_date: d.goLiveDate,
                Integration_Status: 'pending',
                ...(accId ? { Account_Name: { id: accId } } : {}),
                ...(conId ? { Contact_Name: { id: conId } } : {}),
                Description: `[${DEMO_DATASET_V2_MARKER}:${d.scenarioCode}] ${d.expectedBehavior}`,
              },
              dealMeta
            );
            const created = await crm.createModuleRecord('Deals', dealPayload, {
              correlationId,
              idempotencyKey: `${DEMO_DATASET_V2_MARKER}:${d.dealKey}:deal`,
            });
            crmDealId = created.data.id;
          }
          operations.push({
            entityKind: 'Deal',
            fixtureKey: d.dealKey,
            action: d.isSimulatedLocalScenario ? 'SIMULATED_ONLY_PLAN' : 'CREATE',
            crmId: crmDealId,
            details: `[${d.scenarioCode}] ${d.dealName} (${d.amountSubtotalAed} AED)`,
          });
        }
        dealIdByKey.set(d.dealKey, crmDealId);

        const prodId = productIdByKey.get(d.productKey);
        const prod = productByKey.get(d.productKey)!;
        if (crmDealId && prodId) {
          const rel = await crm.getDealRelatedProducts(
            crmDealId,
            ['id', 'Product_Name', 'Product_Code'],
            { correlationId }
          );
          const already = rel.data.some((p) => p.id === prodId);
          if (already) {
            operations.push({
              entityKind: 'Deal/Product',
              fixtureKey: d.dealKey,
              action: 'ALREADY_ASSOCIATED',
              crmId: crmDealId,
              details: `Product ${prod.productCode} already associated`,
            });
          } else {
            if (execute) {
              await crm.associateDealProduct(crmDealId, prodId, {
                correlationId,
                idempotencyKey: `${DEMO_DATASET_V2_MARKER}:${d.dealKey}:product-assoc`,
              });
            }
            operations.push({
              entityKind: 'Deal/Product',
              fixtureKey: d.dealKey,
              action: 'ASSOCIATE',
              crmId: crmDealId,
              details: `Associate Product ${prod.productCode}`,
            });
          }
        }
      }
    }

    return {
      mode: options.offline ? 'OFFLINE_PLAN' : execute ? 'EXECUTED' : 'DRY_RUN',
      marker: DEMO_DATASET_V2_MARKER,
      generatedAt: new Date().toISOString(),
      correlationId,
      preservedLiveRecords: PRESERVED_LIVE_DEMO_RECORDS,
      counts: {
        preservedCustomers: 1,
        v2FictionalCustomers: DEMO_CUSTOMERS_V2.length,
        totalCustomersRepresented: 1 + DEMO_CUSTOMERS_V2.length,
        v2Products: DEMO_PRODUCTS_V2.length,
        preservedDeals: 1,
        v2Deals: DEMO_DEALS_V2.length,
        totalDealsRepresented: 1 + DEMO_DEALS_V2.length,
        scenariosCovered: DEMO_DEALS_V2.length,
      },
      scenarios: DEMO_DEALS_V2.map((d) => ({
        scenarioNumber: d.scenarioNumber,
        scenarioCode: d.scenarioCode,
        scenarioName: d.scenarioName,
        executionTrack: d.executionTrack,
        isSimulatedLocalScenario: d.isSimulatedLocalScenario,
        dealKey: d.dealKey,
        dealName: d.dealName,
        customerName: customerByKey.get(d.customerKey)?.accountName ?? d.customerKey,
        crmDealId: dealIdByKey.get(d.dealKey) ?? null,
        expectedBehavior: d.expectedBehavior,
        booksWorkflowPlan: d.booksWorkflowPlan,
      })),
      operations,
    };
  }

  return {
    generateReport,
  };
}

export const demoDatasetV2Seeder = createDemoDatasetV2Seeder();
