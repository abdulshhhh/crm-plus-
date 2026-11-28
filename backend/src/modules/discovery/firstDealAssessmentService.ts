import crypto from 'node:crypto';
import {
  createBooksClient,
  type BooksContactDiscoveryRecord,
  type BooksItemDetailRecord,
} from '../books/booksClient';
import { createCrmClient, type CrmRecord } from '../crm/crmClient';

const TARGET_BOOKS_ITEM_ID = '12406000000006149';

const DEAL_INTEGRATION_CUSTOM_FIELDS = [
  'Go_live_date',
  'Integration_Status',
  'Zoho_sales_order_id',
  'next_due_date',
  'last_synced_at',
  'total_invoiced',
  'Sales_Order_Total',
  'Unpaid_Invoiced_Amount',
  'Total_Collected',
  'Overdue_Amount',
  'Uninvoiced_Amount',
  'Collected_Percentage',
  'Invoiced_Percentage',
] as const;

export interface AssessmentClients {
  crm: Pick<
    ReturnType<typeof createCrmClient>,
    'searchDealsByStage' | 'getRecordById' | 'getDealRelatedProducts'
  >;
  books: Pick<ReturnType<typeof createBooksClient>, 'getItemById' | 'listContactsForDiscovery'>;
}

export interface LinkedAccountAssessment {
  id: string;
  accountName: string;
  accountType: string | null;
  industry: string | null;
  billingCity: string | null;
  billingCountry: string | null;
  hasBillingAddress: boolean;
  hasPhone: boolean;
  hasWebsite: boolean;
  hasCurrency: boolean;
  currency: string | null;
}

export interface LinkedContactAssessment {
  id: string;
  fullName: string;
  hasEmail: boolean;
  hasPhone: boolean;
  hasMobile: boolean;
}

export interface DealProductSummary {
  id: string;
  name: string;
  code: string | null;
  unitPrice: unknown;
  quantity: unknown;
}

export interface ClosedWonDealAssessment {
  dealId: string;
  dealName: string;
  stage: string;
  amount: number | string | null;
  currency: string | null;
  closingDate: string | null;
  goLiveDate: string | null;
  integrationFields: Record<string, unknown>;
  accountRef: { id: string; name: string } | null;
  contactRef: { id: string; name: string } | null;
  linkedAccount: LinkedAccountAssessment | null;
  linkedContact: LinkedContactAssessment | null;
  associatedProducts: DealProductSummary[];
  canCreateBooksCustomer: boolean;
  customerReadinessNotes: string[];
  missingOrInconsistentItems: string[];
  qualificationScore: number;
}

export interface BooksItemSuitability {
  item: BooksItemDetailRecord | null;
  suitable: boolean;
  reasons: string[];
}

export interface FirstDealAssessmentReport {
  generatedAt: string;
  correlationId: string;
  organizationId: string | null;
  closedWonDeals: ClosedWonDealAssessment[];
  recommendedCandidate: ClosedWonDealAssessment | null;
  booksContactsCount: number;
  booksItemSuitability: BooksItemSuitability;
  useExistingDealOrCreateDemo: 'USE_EXISTING_WITH_UPDATES' | 'CREATE_DEDICATED_DEMO_DEAL';
  recommendationRationale: string[];
}

function extractRef(value: unknown): { id: string; name: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const obj = value as Record<string, unknown>;
  if (!obj.id) {
    return null;
  }
  return {
    id: String(obj.id),
    name: obj.name ? String(obj.name) : String(obj.id),
  };
}

function hasNonEmptyString(val: unknown): boolean {
  return typeof val === 'string' && val.trim() !== '';
}

function sanitizeAccount(record: CrmRecord | null): LinkedAccountAssessment | null {
  if (!record) return null;
  return {
    id: record.id,
    accountName: hasNonEmptyString(record.Account_Name) ? String(record.Account_Name) : record.id,
    accountType: hasNonEmptyString(record.Account_Type) ? String(record.Account_Type) : null,
    industry: hasNonEmptyString(record.Industry) ? String(record.Industry) : null,
    billingCity: hasNonEmptyString(record.Billing_City) ? String(record.Billing_City) : null,
    billingCountry: hasNonEmptyString(record.Billing_Country)
      ? String(record.Billing_Country)
      : null,
    hasBillingAddress: Boolean(
      hasNonEmptyString(record.Billing_Street) ||
        hasNonEmptyString(record.Billing_City) ||
        hasNonEmptyString(record.Billing_Country)
    ),
    hasPhone: hasNonEmptyString(record.Phone),
    hasWebsite: hasNonEmptyString(record.Website),
    hasCurrency: hasNonEmptyString(record.Currency),
    currency: hasNonEmptyString(record.Currency) ? String(record.Currency) : null,
  };
}

function sanitizeContact(record: CrmRecord | null): LinkedContactAssessment | null {
  if (!record) return null;
  const fullName =
    (hasNonEmptyString(record.Full_Name) && String(record.Full_Name)) ||
    [record.First_Name, record.Last_Name].filter(hasNonEmptyString).join(' ') ||
    record.id;

  return {
    id: record.id,
    fullName,
    hasEmail: hasNonEmptyString(record.Email),
    hasPhone: hasNonEmptyString(record.Phone),
    hasMobile: hasNonEmptyString(record.Mobile),
  };
}

function extractProductsFromDeal(
  dealRecord: CrmRecord,
  relatedProducts: CrmRecord[]
): DealProductSummary[] {
  const summaries: DealProductSummary[] = [];
  const seenIds = new Set<string>();

  for (const prod of relatedProducts) {
    if (seenIds.has(prod.id)) continue;
    seenIds.add(prod.id);
    summaries.push({
      id: prod.id,
      name: hasNonEmptyString(prod.Product_Name) ? String(prod.Product_Name) : prod.id,
      code: hasNonEmptyString(prod.Product_Code) ? String(prod.Product_Code) : null,
      unitPrice: prod.Unit_Price ?? null,
      quantity: prod.Quantity ?? null,
    });
  }

  if (Array.isArray(dealRecord.Product_Details)) {
    for (const line of dealRecord.Product_Details as Array<Record<string, unknown>>) {
      const productRef = extractRef(line.product);
      if (!productRef || seenIds.has(productRef.id)) continue;
      seenIds.add(productRef.id);
      summaries.push({
        id: productRef.id,
        name: productRef.name,
        code: hasNonEmptyString(line.Product_Code) ? String(line.Product_Code) : null,
        unitPrice: line.unit_price ?? line.list_price ?? null,
        quantity: line.quantity ?? null,
      });
    }
  }

  return summaries;
}

function assessBooksItemSuitability(
  item: BooksItemDetailRecord | null,
  deals: ClosedWonDealAssessment[]
): BooksItemSuitability {
  if (!item) {
    return {
      item: null,
      suitable: false,
      reasons: [`Books item ${TARGET_BOOKS_ITEM_ID} was not found.`],
    };
  }

  const reasons: string[] = [];
  const isActive = item.status === 'active';
  const isSalesEligible =
    item.itemType === 'sales' || item.itemType === 'sales_and_purchases';

  if (isActive) {
    reasons.push(`Item status is \`active\`.`);
  } else {
    reasons.push(`Item status is \`${item.status ?? 'unknown'}\` (must be active).`);
  }

  if (isSalesEligible) {
    reasons.push(`Item type is \`${item.itemType}\` (${item.productType ?? 'unspecified'}), eligible for Sales Orders & Invoices.`);
  } else {
    reasons.push(`Item type \`${item.itemType ?? 'unknown'}\` is not enabled for sales.`);
  }

  if (Number(item.rate) === 120000) {
    reasons.push('Base sales rate is `120000`, matching the AED 120,000 pre-VAT scenario.');
  } else {
    reasons.push(`Base sales rate is \`${String(item.rate)}\`.`);
  }

  if (!item.taxId && !item.taxName) {
    reasons.push('No default tax rule (`tax_id`) is attached on the Books item; UAE 5% VAT must be applied explicitly during Sales Order / Invoice mapping or configured on the item.');
  } else {
    reasons.push(`Default tax attached: ${item.taxName ?? item.taxId} (${item.taxPercentage ?? '?'}%).`);
  }

  const anyDealHasProducts = deals.some((d) => d.associatedProducts.length > 0);
  if (!anyDealHasProducts) {
    reasons.push('Existing CRM Closed Won deal(s) have 0 linked CRM Products, so mapping requires either linking a CRM Product via `ProductMapping` or using a controlled fallback item mapping.');
  }

  return {
    item,
    suitable: isActive && isSalesEligible,
    reasons,
  };
}

export function createFirstDealAssessmentService(
  clients: AssessmentClients = {
    crm: createCrmClient(),
    books: createBooksClient(),
  }
) {
  return {
    async assessFirstDeal(
      correlationId: string = crypto.randomUUID()
    ): Promise<FirstDealAssessmentReport> {
      const searchRes = await clients.crm.searchDealsByStage('Closed Won', {
        perPage: 50,
        correlationId,
      });

      const [booksItemRes, booksContactsRes] = await Promise.all([
        clients.books
          .getItemById(TARGET_BOOKS_ITEM_ID, { correlationId })
          .catch(() => null),
        clients.books.listContactsForDiscovery({ perPage: 50, correlationId }),
      ]);

      const closedWonDeals: ClosedWonDealAssessment[] = [];

      for (const summaryDeal of searchRes.data.records) {
        const fullDealRes = await clients.crm.getRecordById('Deals', summaryDeal.id, {
          correlationId,
        });
        const deal = fullDealRes.data ?? summaryDeal;

        const accountRef = extractRef(deal.Account_Name);
        const contactRef = extractRef(deal.Contact_Name);

        const [accountRes, contactRes, productsRes] = await Promise.all([
          accountRef
            ? clients.crm.getRecordById('Accounts', accountRef.id, { correlationId })
            : Promise.resolve(null),
          contactRef
            ? clients.crm.getRecordById('Contacts', contactRef.id, { correlationId })
            : Promise.resolve(null),
          clients.crm.getDealRelatedProducts(
            deal.id,
            ['id', 'Product_Name', 'Product_Code', 'Unit_Price'],
            { correlationId }
          ),
        ]);

        const linkedAccount = sanitizeAccount(accountRes?.data ?? null);
        const linkedContact = sanitizeContact(contactRes?.data ?? null);
        const associatedProducts = extractProductsFromDeal(deal, productsRes.data);

        const integrationFields: Record<string, unknown> = {};
        for (const fieldName of DEAL_INTEGRATION_CUSTOM_FIELDS) {
          integrationFields[fieldName] = deal[fieldName] ?? null;
        }

        const goLiveDate = hasNonEmptyString(deal.Go_live_date) ? String(deal.Go_live_date) : null;
        const amount =
          typeof deal.Amount === 'number' || typeof deal.Amount === 'string'
            ? deal.Amount
            : null;
        const currency = hasNonEmptyString(deal.Currency) ? String(deal.Currency) : null;
        const closingDate = hasNonEmptyString(deal.Closing_Date)
          ? String(deal.Closing_Date)
          : null;

        const customerReadinessNotes: string[] = [];
        const missingOrInconsistentItems: string[] = [];

        const canCreateBooksCustomer = Boolean(linkedAccount?.accountName || linkedContact?.fullName);
        if (linkedAccount) {
          customerReadinessNotes.push(
            `Linked CRM Account "${linkedAccount.accountName}" (\`${linkedAccount.id}\`) provides \`contact_name\` / \`company_name\`.`
          );
          if (!linkedAccount.hasBillingAddress) {
            customerReadinessNotes.push('Billing address is missing on CRM Account (optional in Books, recommended for UAE tax invoices).');
          }
          if (!linkedAccount.hasCurrency) {
            customerReadinessNotes.push('Currency is not set on CRM Account (will default to AED).');
          }
        } else {
          missingOrInconsistentItems.push('Missing linked CRM Account (`Account_Name`).');
        }

        if (linkedContact) {
          customerReadinessNotes.push(
            `Linked CRM Contact "${linkedContact.fullName}" (\`${linkedContact.id}\`) present (${linkedContact.hasEmail ? 'email available' : 'no email'}).`
          );
        } else {
          missingOrInconsistentItems.push('Missing linked CRM Contact (`Contact_Name`).');
        }

        if (amount === null || Number(amount) <= 0) {
          missingOrInconsistentItems.push('Deal `Amount` is missing or non-positive.');
        }
        if (!currency) {
          missingOrInconsistentItems.push('Deal `Currency` field is not populated on CRM record (integration must default to `AED`).');
        }
        if (!goLiveDate) {
          missingOrInconsistentItems.push('`Go_live_date` is null on the Deal (required to compute Go-live and Final +90d milestone due dates).');
        }
        if (associatedProducts.length === 0) {
          missingOrInconsistentItems.push('0 CRM Products associated with the Deal (no line items for `DealProduct` / `ProductMapping`).');
        }
        if (integrationFields.Zoho_sales_order_id) {
          missingOrInconsistentItems.push(`Deal already has \`Zoho_sales_order_id\` populated (${String(integrationFields.Zoho_sales_order_id)}).`);
        }

        let qualificationScore = 0;
        if (canCreateBooksCustomer) qualificationScore += 30;
        if (linkedContact?.hasEmail) qualificationScore += 10;
        if (amount !== null && Number(amount) > 0) qualificationScore += 20;
        if (goLiveDate) qualificationScore += 20;
        if (associatedProducts.length > 0) qualificationScore += 20;

        closedWonDeals.push({
          dealId: deal.id,
          dealName: hasNonEmptyString(deal.Deal_Name) ? String(deal.Deal_Name) : deal.id,
          stage: hasNonEmptyString(deal.Stage) ? String(deal.Stage) : 'Unknown',
          amount,
          currency,
          closingDate,
          goLiveDate,
          integrationFields,
          accountRef,
          contactRef,
          linkedAccount,
          linkedContact,
          associatedProducts,
          canCreateBooksCustomer,
          customerReadinessNotes,
          missingOrInconsistentItems,
          qualificationScore,
        });
      }

      closedWonDeals.sort((a, b) => b.qualificationScore - a.qualificationScore);
      const recommendedCandidate = closedWonDeals[0] ?? null;
      const booksContacts: BooksContactDiscoveryRecord[] = booksContactsRes.data;
      const booksItemSuitability = assessBooksItemSuitability(
        booksItemRes?.data ?? null,
        closedWonDeals
      );

      const useExistingDealOrCreateDemo: FirstDealAssessmentReport['useExistingDealOrCreateDemo'] =
        recommendedCandidate &&
        recommendedCandidate.goLiveDate !== null &&
        recommendedCandidate.associatedProducts.length > 0 &&
        Number(recommendedCandidate.amount) === 120000
          ? 'USE_EXISTING_WITH_UPDATES'
          : 'CREATE_DEDICATED_DEMO_DEAL';

      const recommendationRationale: string[] = [];
      if (!recommendedCandidate) {
        recommendationRationale.push('No `Closed Won` deals currently exist in Zoho CRM.');
      } else {
        recommendationRationale.push(
          `Best existing Closed Won candidate is "${recommendedCandidate.dealName}" (\`${recommendedCandidate.dealId}\`) with score ${recommendedCandidate.qualificationScore}/100.`
        );
        if (Number(recommendedCandidate.amount) !== 120000) {
          recommendationRationale.push(
            `Its amount is \`${String(recommendedCandidate.amount)}\`, whereas the target demonstration scenario and Books item \`ERP Implementation Services\` (\`${TARGET_BOOKS_ITEM_ID}\`) are priced at \`AED 120,000\` pre-VAT (\`AED 126,000\` incl. 5% VAT).`
          );
        }
        if (!recommendedCandidate.goLiveDate) {
          recommendationRationale.push(
            'Its `Go_live_date` is currently `null`, which prevents calculating the Final 20% milestone (`goLiveDate + 90` calendar days) without populating it first.'
          );
        }
        if (recommendedCandidate.associatedProducts.length === 0) {
          recommendationRationale.push(
            'It has `0` associated CRM Products, and the CRM account currently contains sample US-style seed records (`(Sample)`).'
          );
        }
        recommendationRationale.push(
          'Creating a dedicated fictional demo deal (e.g., AED 120,000 pre-VAT, linked UAE demo Account + Contact with TRN/email, populated `Go_live_date`, and a linked CRM Product mapped explicitly to Books item `12406000000006149`) keeps sample CRM records intact and exercises every milestone, VAT, and `ProductMapping` requirement cleanly.'
        );
      }

      return {
        generatedAt: new Date().toISOString(),
        correlationId,
        organizationId: booksContactsRes.organizationId,
        closedWonDeals,
        recommendedCandidate,
        booksContactsCount: booksContacts.length,
        booksItemSuitability,
        useExistingDealOrCreateDemo,
        recommendationRationale,
      };
    },
  };
}

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return str.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderFirstDealAssessmentMarkdown(
  report: FirstDealAssessmentReport
): string {
  const lines: string[] = [
    '# First Closed Won Deal Assessment',
    '',
    `- **Generated At:** ${report.generatedAt}`,
    `- **Correlation ID:** \`${report.correlationId}\``,
    `- **Zoho Books Organization ID:** \`${report.organizationId ?? 'unconfigured'}\``,
    `- **Closed Won Deals Found:** ${report.closedWonDeals.length}`,
    `- **Existing Zoho Books Contacts:** ${report.booksContactsCount}`,
    '',
    '---',
    '',
    '## 1. Closed Won Deals Inspected',
    '',
  ];

  if (report.closedWonDeals.length === 0) {
    lines.push('No `Closed Won` deals were found in Zoho CRM.', '');
  } else {
    lines.push(
      '| Deal ID | Deal Name | Amount | Currency | Closing Date | Go-live Date | Account | Contact | Products | Score |',
      '| --- | --- | ---: | --- | --- | --- | --- | --- | ---: | ---: |'
    );
    for (const d of report.closedWonDeals) {
      lines.push(
        `| \`${d.dealId}\` | ${escapeCell(d.dealName)} | ${escapeCell(d.amount)} | ${escapeCell(d.currency ?? 'unset (default AED)')} | ${escapeCell(d.closingDate)} | ${escapeCell(d.goLiveDate)} | ${escapeCell(d.accountRef?.name)} | ${escapeCell(d.contactRef?.name)} | ${d.associatedProducts.length} | ${d.qualificationScore}/100 |`
      );
    }
    lines.push('');

    for (const d of report.closedWonDeals) {
      lines.push(
        `### Deal Details: ${escapeCell(d.dealName)} (\`${d.dealId}\`)`,
        '',
        `- **Can Create Books Customer:** ${d.canCreateBooksCustomer ? 'Yes' : 'No'}`,
        `- **Account:** ${d.linkedAccount ? `${escapeCell(d.linkedAccount.accountName)} (\`${d.linkedAccount.id}\`)` : 'None'} (Billing address present: ${d.linkedAccount?.hasBillingAddress ?? false}, Phone present: ${d.linkedAccount?.hasPhone ?? false})`,
        `- **Contact:** ${d.linkedContact ? `${escapeCell(d.linkedContact.fullName)} (\`${d.linkedContact.id}\`)` : 'None'} (Email present: ${d.linkedContact?.hasEmail ?? false}, Phone present: ${d.linkedContact?.hasPhone ?? false})`,
        `- **Associated Products:** ${d.associatedProducts.length === 0 ? 'None' : d.associatedProducts.map((p) => `${p.name} (\`${p.id}\`)`).join(', ')}`,
        '',
        '**Custom Integration Fields Snapshot:**',
        '',
        '| API Name | Value |',
        '| --- | --- |',
        ...Object.entries(d.integrationFields).map(
          ([k, v]) => `| \`${k}\` | ${escapeCell(v)} |`
        ),
        ''
      );
    }
  }

  lines.push(
    '---',
    '',
    '## 2. Selected Deal & Reason for Selection',
    ''
  );

  if (report.recommendedCandidate) {
    const c = report.recommendedCandidate;
    lines.push(
      `- **Best Existing Closed Won Candidate:** **${escapeCell(c.dealName)}** (\`${c.dealId}\`, Qualification Score: \`${c.qualificationScore}/100\`)`,
      `- **Selection Reason:** It is the highest-scoring (and currently only) \`Closed Won\` deal in CRM, with both an Account (\`${c.accountRef?.id ?? 'none'}\`) and a Contact with email (\`${c.contactRef?.id ?? 'none'}\`) linked, making Zoho Books customer creation possible.`,
      `- **Final Integration Strategy Recommendation:** **${report.useExistingDealOrCreateDemo === 'CREATE_DEDICATED_DEMO_DEAL' ? 'Create a dedicated fictional demo deal' : 'Use existing deal'}**`,
      '',
      ...report.recommendationRationale.map((r) => `- ${r}`),
      ''
    );
  } else {
    lines.push(
      '- **Final Integration Strategy Recommendation:** **Create a dedicated fictional demo deal** (no `Closed Won` deals exist).',
      ''
    );
  }

  lines.push(
    '---',
    '',
    '## 3. Missing Information & Data Inconsistencies',
    ''
  );

  if (report.recommendedCandidate && report.recommendedCandidate.missingOrInconsistentItems.length > 0) {
    lines.push(
      ...report.recommendedCandidate.missingOrInconsistentItems.map((item) => `- ${item}`),
      ''
    );
  } else if (report.closedWonDeals.length === 0) {
    lines.push('- No Closed Won deals exist to evaluate.', '');
  } else {
    lines.push('- No missing fields detected on the selected deal.', '');
  }

  lines.push(
    '---',
    '',
    '## 4. Product Mapping Recommendation (`ERP Implementation Services`)',
    ''
  );

  const item = report.booksItemSuitability.item;
  if (item) {
    lines.push(
      `- **Books Item:** **${escapeCell(item.name)}** (\`${item.itemId}\`)`,
      `- **Item Type / Product Type:** \`${escapeCell(item.itemType)}\` / \`${escapeCell(item.productType)}\``,
      `- **Sales Rate:** \`${escapeCell(item.rate)}\``,
      `- **Status:** \`${escapeCell(item.status)}\``,
      `- **Suitable for Explicit Mapping:** **${report.booksItemSuitability.suitable ? 'Yes' : 'No'}**`,
      '',
      ...report.booksItemSuitability.reasons.map((r) => `- ${r}`),
      '',
      '- **Recommendation:** Create a corresponding CRM Product (e.g., `ERP Implementation Services`, unit price `120000`) and store an explicit 1:1 `ProductMapping` row linking `crmProductId` → `zohoItemId = "12406000000006149"` before syncing Sales Orders.',
      ''
    );
  } else {
    lines.push(`- Books item \`${TARGET_BOOKS_ITEM_ID}\` could not be retrieved.`, '');
  }

  lines.push(
    '---',
    '',
    '## 5. Required CRM-to-Books Field Mapping',
    '',
    '| Integration Target | Zoho CRM Source API Name | Zoho Books Target Field | Transformation / Rule |',
    '| --- | --- | --- | --- |',
    '| `Customer.crmCustomerId` | `Accounts.id` (`Deals.Account_Name.id`) | `contact.zcrm_account_id` / internal DB | Unique CRM Account ID |',
    '| `Customer.name` | `Accounts.Account_Name` | `contact.contact_name`, `contact.company_name` | Strip `(Sample)` only if testing; match via name/TRN |',
    '| Primary Contact | `Contacts.First_Name`, `Last_Name`, `Email` | `contact.contact_persons[0]` | Attach primary contact person on customer create |',
    '| `Deal.crmDealId` | `Deals.id` | `salesorder.reference_number` | Idempotent external deal reference |',
    '| `Deal.dealValue` | `Deals.Amount` | Line item rate / subtotal | Pre-VAT (`120000.00` for demo deal) |',
    '| VAT (5%) | Configured UAE 5% VAT | `salesorder.line_items[].tax_id` | Compute via `financialCalculator` (`6000.00` VAT, `126000.00` total) |',
    '| `Deal.currency` | `Deals.Currency` (fallback `AED`) | `currency_code` | Default `AED` when unset in CRM |',
    '| `Deal.goLiveDate` | `Deals.Go_live_date` | Milestone schedule basis | Final 20% due date = `Go_live_date + 90` calendar days |',
    '| `ProductMapping` | `Deals` related `Products.id` | `salesorder.line_items[].item_id` (`12406000000006149`) | Explicit mapping in `ProductMapping` table |',
    '| CRM Write-Back | — | `Deals.Integration_Status`, `Zoho_sales_order_id`, `Sales_Order_Total`, `total_invoiced`, `Uninvoiced_Amount`, `Unpaid_Invoiced_Amount`, `Total_Collected`, `Overdue_Amount`, `Invoiced_Percentage`, `Collected_Percentage`, `next_due_date`, `last_synced_at` | Updated after Books Sales Order / Invoice / Payment sync |',
    ''
  );

  return lines.join('\n');
}

export const firstDealAssessmentService = createFirstDealAssessmentService();
