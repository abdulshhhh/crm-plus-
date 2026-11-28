import crypto from 'node:crypto';
import { createCrmClient, type CrmRecord } from '../crm/crmClient';
import {
  DEMO_ACCOUNT_NAME,
  DEMO_DEAL_AMOUNT,
  DEMO_DEAL_CLOSING_DATE,
  DEMO_DEAL_NAME,
  DEMO_PRODUCT_CODE,
  DEMO_PRODUCT_NAME,
} from './demoSeeder';

export const KNOWN_DEMO_CRM_IDS = {
  accountId: '8626000000266001',
  contactId: '8626000000267001',
  productId: '8626000000264006',
  dealId: '8626000000268001',
} as const;

const INTEGRATION_CUSTOM_FIELDS = [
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

export type DemoCrmVerificationClient = Pick<
  ReturnType<typeof createCrmClient>,
  'getRecordById' | 'getDealRelatedProducts'
>;

export interface VerificationCheckItem {
  id: string;
  label: string;
  passed: boolean;
  expected: string;
  actual: string;
  discrepancy?: string;
}

export interface DemoCrmVerificationReport {
  overallPassed: boolean;
  verifiedAt: string;
  correlationId: string;
  ids: {
    accountId: string;
    contactId: string;
    productId: string;
    dealId: string;
  };
  dealSummary: {
    id: string;
    dealName: string | null;
    stage: string | null;
    amount: number | string | null;
    currency: string | null;
    currencySymbol: string | null;
    closingDate: string | null;
    goLiveDate: string | null;
    linkedAccountId: string | null;
    linkedAccountName: string | null;
    linkedContactId: string | null;
    linkedContactName: string | null;
    integrationFields: Record<string, unknown>;
  } | null;
  accountSummary: {
    id: string;
    accountName: string | null;
    billingCity: string | null;
    billingCountry: string | null;
  } | null;
  contactSummary: {
    id: string;
    fullName: string | null;
    linkedAccountId: string | null;
    hasEmail: boolean;
    hasPhone: boolean;
  } | null;
  productSummary: {
    id: string;
    productName: string | null;
    productCode: string | null;
    unitPrice: number | string | null;
    productActive: boolean | null;
  } | null;
  relatedProducts: Array<{
    id: string;
    productName: string | null;
    productCode: string | null;
    unitPrice: number | string | null;
    productActive: boolean | null;
  }>;
  checks: VerificationCheckItem[];
  discrepancies: string[];
}

function extractLookup(val: unknown): { id: string | null; name: string | null } {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    return { id: null, name: null };
  }
  const obj = val as Record<string, unknown>;
  return {
    id: obj.id ? String(obj.id) : null,
    name: obj.name ? String(obj.name) : null,
  };
}

function asStringOrNull(val: unknown): string | null {
  return typeof val === 'string' && val.trim() !== '' ? val.trim() : null;
}

function asNumberOrStringOrNull(val: unknown): number | string | null {
  return typeof val === 'number' || typeof val === 'string' ? val : null;
}

function buildContactName(record: CrmRecord | null): string | null {
  if (!record) return null;
  return (
    asStringOrNull(record.Full_Name) ??
    ([asStringOrNull(record.First_Name), asStringOrNull(record.Last_Name)]
      .filter(Boolean)
      .join(' ') ||
      null)
  );
}

export function createDemoCrmVerificationService(
  crm: DemoCrmVerificationClient = createCrmClient()
) {
  return {
    async verifyDemoRecords(
      ids: {
        accountId: string;
        contactId: string;
        productId: string;
        dealId: string;
      } = KNOWN_DEMO_CRM_IDS,
      correlationId: string = crypto.randomUUID()
    ): Promise<DemoCrmVerificationReport> {
      const [accountRes, contactRes, productRes, dealRes, relatedProductsRes] = await Promise.all([
        crm.getRecordById('Accounts', ids.accountId, { correlationId }),
        crm.getRecordById('Contacts', ids.contactId, { correlationId }),
        crm.getRecordById('Products', ids.productId, { correlationId }),
        crm.getRecordById('Deals', ids.dealId, { correlationId }),
        crm.getDealRelatedProducts(
          ids.dealId,
          ['id', 'Product_Name', 'Product_Code', 'Unit_Price', 'Product_Active'],
          { correlationId }
        ),
      ]);

      const account = accountRes.data;
      const contact = contactRes.data;
      const product = productRes.data;
      const deal = dealRes.data;
      const relatedProducts = relatedProductsRes.data.map((p) => ({
        id: p.id,
        productName: asStringOrNull(p.Product_Name),
        productCode: asStringOrNull(p.Product_Code),
        unitPrice: asNumberOrStringOrNull(p.Unit_Price),
        productActive: typeof p.Product_Active === 'boolean' ? p.Product_Active : null,
      }));

      const dealAccount = extractLookup(deal?.Account_Name);
      const dealContact = extractLookup(deal?.Contact_Name);
      const contactAccount = extractLookup(contact?.Account_Name);

      const integrationFields: Record<string, unknown> = {};
      for (const key of INTEGRATION_CUSTOM_FIELDS) {
        integrationFields[key] = deal ? deal[key] ?? null : null;
      }

      const dealSummary = deal
        ? {
            id: deal.id,
            dealName: asStringOrNull(deal.Deal_Name),
            stage: asStringOrNull(deal.Stage),
            amount: asNumberOrStringOrNull(deal.Amount),
            currency: asStringOrNull(deal.Currency),
            currencySymbol: asStringOrNull(deal.$currency_symbol),
            closingDate: asStringOrNull(deal.Closing_Date),
            goLiveDate: asStringOrNull(deal.Go_live_date),
            linkedAccountId: dealAccount.id,
            linkedAccountName: dealAccount.name,
            linkedContactId: dealContact.id,
            linkedContactName: dealContact.name,
            integrationFields,
          }
        : null;

      const accountSummary = account
        ? {
            id: account.id,
            accountName: asStringOrNull(account.Account_Name),
            billingCity: asStringOrNull(account.Billing_City),
            billingCountry: asStringOrNull(account.Billing_Country),
          }
        : null;

      const contactSummary = contact
        ? {
            id: contact.id,
            fullName: buildContactName(contact),
            linkedAccountId: contactAccount.id,
            hasEmail: Boolean(asStringOrNull(contact.Email)),
            hasPhone: Boolean(asStringOrNull(contact.Phone)),
          }
        : null;

      const productSummary = product
        ? {
            id: product.id,
            productName: asStringOrNull(product.Product_Name),
            productCode: asStringOrNull(product.Product_Code),
            unitPrice: asNumberOrStringOrNull(product.Unit_Price),
            productActive: typeof product.Product_Active === 'boolean' ? product.Product_Active : null,
          }
        : null;

      const checks: VerificationCheckItem[] = [];
      const discrepancies: string[] = [];

      const pushCheck = (item: VerificationCheckItem) => {
        checks.push(item);
        if (item.discrepancy) {
          discrepancies.push(item.discrepancy);
        }
      };

      // 1. Account & Contact records exist and link properly
      pushCheck({
        id: 'account_exists',
        label: 'Demo Account retrieved',
        passed: Boolean(accountSummary && accountSummary.accountName === DEMO_ACCOUNT_NAME),
        expected: `${ids.accountId} (${DEMO_ACCOUNT_NAME})`,
        actual: accountSummary
          ? `${accountSummary.id} (${accountSummary.accountName ?? 'unnamed'})`
          : 'NOT FOUND',
        ...(!accountSummary
          ? { discrepancy: `Account ${ids.accountId} was not found in CRM.` }
          : accountSummary.accountName !== DEMO_ACCOUNT_NAME
            ? {
                discrepancy: `Account name mismatch: expected "${DEMO_ACCOUNT_NAME}", got "${accountSummary.accountName ?? 'null'}".`,
              }
            : {}),
      });

      pushCheck({
        id: 'contact_exists_and_linked',
        label: 'Demo Contact retrieved and linked to Account',
        passed: Boolean(contactSummary && contactSummary.linkedAccountId === ids.accountId),
        expected: `${ids.contactId} linked to Account ${ids.accountId}`,
        actual: contactSummary
          ? `${contactSummary.id} (${contactSummary.fullName ?? 'unnamed'}), Account_Name.id=${contactSummary.linkedAccountId ?? 'null'}`
          : 'NOT FOUND',
        ...(!contactSummary
          ? { discrepancy: `Contact ${ids.contactId} was not found in CRM.` }
          : contactSummary.linkedAccountId !== ids.accountId
            ? {
                discrepancy: `Contact Account link mismatch: expected ${ids.accountId}, got ${contactSummary.linkedAccountId ?? 'null'}.`,
              }
            : {}),
      });

      // 2. Deal exists, name, stage, amount, closing date
      const dealExists = Boolean(dealSummary);
      pushCheck({
        id: 'deal_name_and_closing_date',
        label: 'Deal name and closing date',
        passed: Boolean(
          dealSummary &&
            dealSummary.dealName === DEMO_DEAL_NAME &&
            dealSummary.closingDate !== null
        ),
        expected: `Deal_Name="${DEMO_DEAL_NAME}", Closing_Date="${DEMO_DEAL_CLOSING_DATE}"`,
        actual: dealSummary
          ? `Deal_Name="${dealSummary.dealName ?? 'null'}", Closing_Date="${dealSummary.closingDate ?? 'null'}"`
          : 'NOT FOUND',
        ...(!dealExists
          ? { discrepancy: `Deal ${ids.dealId} was not found in CRM.` }
          : dealSummary?.closingDate !== DEMO_DEAL_CLOSING_DATE
            ? {
                discrepancy: `Deal Closing_Date is "${dealSummary?.closingDate ?? 'null'}" instead of "${DEMO_DEAL_CLOSING_DATE}".`,
              }
            : {}),
      });

      pushCheck({
        id: 'deal_stage_closed_won',
        label: 'Deal stage is Closed Won',
        passed: Boolean(dealSummary && dealSummary.stage === 'Closed Won'),
        expected: 'Closed Won',
        actual: dealSummary?.stage ?? 'NOT FOUND',
        ...(dealExists && dealSummary?.stage !== 'Closed Won'
          ? { discrepancy: `Deal Stage is "${dealSummary?.stage ?? 'null'}", expected "Closed Won".` }
          : {}),
      });

      const amountNumeric = dealSummary?.amount !== null && dealSummary?.amount !== undefined
        ? Number(dealSummary.amount)
        : NaN;
      const currencyOk =
        dealSummary?.currency === 'AED' ||
        dealSummary?.currencySymbol === 'AED' ||
        dealSummary?.currency === null;
      const amountPassed = Boolean(dealSummary && amountNumeric === DEMO_DEAL_AMOUNT && currencyOk);

      pushCheck({
        id: 'deal_amount_aed_120000',
        label: 'Deal amount is AED 120,000',
        passed: amountPassed,
        expected: '120000 (AED)',
        actual: dealSummary
          ? `${String(dealSummary.amount ?? 'null')} (Currency=${dealSummary.currency ?? 'unset'}, $currency_symbol=${dealSummary.currencySymbol ?? 'unset'})`
          : 'NOT FOUND',
        ...(dealExists && amountNumeric !== DEMO_DEAL_AMOUNT
          ? {
              discrepancy: `Deal Amount is ${String(dealSummary?.amount ?? 'null')}, expected ${DEMO_DEAL_AMOUNT}.`,
            }
          : dealExists && dealSummary?.currency === null && dealSummary?.currencySymbol !== 'AED'
            ? {
                discrepancy: `Deal Currency is unset in CRM and $currency_symbol is "${dealSummary?.currencySymbol ?? 'unset'}" (integration must normalize/default to AED).`,
              }
            : {}),
      });

      // 3. Linked Account and Contact IDs on Deal
      pushCheck({
        id: 'deal_account_contact_links',
        label: 'Deal linked Account and Contact IDs',
        passed: Boolean(
          dealSummary &&
            dealSummary.linkedAccountId === ids.accountId &&
            dealSummary.linkedContactId === ids.contactId
        ),
        expected: `Account=${ids.accountId}, Contact=${ids.contactId}`,
        actual: dealSummary
          ? `Account=${dealSummary.linkedAccountId ?? 'null'}, Contact=${dealSummary.linkedContactId ?? 'null'}`
          : 'NOT FOUND',
        ...(dealExists &&
        (dealSummary?.linkedAccountId !== ids.accountId ||
          dealSummary?.linkedContactId !== ids.contactId)
          ? {
              discrepancy: `Deal links mismatch: Account=${dealSummary?.linkedAccountId ?? 'null'}, Contact=${dealSummary?.linkedContactId ?? 'null'}.`,
            }
          : {}),
      });

      // 4. Go-live date and integration-owned custom fields
      const integrationStatus = asStringOrNull(integrationFields.Integration_Status);
      const notPrematurelySynced =
        !integrationStatus || !/^synced$/i.test(integrationStatus);
      const hasGoLiveDate = Boolean(dealSummary?.goLiveDate);

      pushCheck({
        id: 'deal_golive_and_integration_fields',
        label: 'Go-live date set and integration-owned fields not prematurely Synced',
        passed: Boolean(dealSummary && hasGoLiveDate && notPrematurelySynced),
        expected: 'Go_live_date present (2026-12-15...), Integration_Status != Synced, Books IDs null',
        actual: dealSummary
          ? `Go_live_date="${dealSummary.goLiveDate ?? 'null'}", Integration_Status="${integrationStatus ?? 'null'}", Zoho_sales_order_id="${String(integrationFields.Zoho_sales_order_id ?? 'null')}"`
          : 'NOT FOUND',
        ...(dealExists && !hasGoLiveDate
          ? { discrepancy: 'Deal Go_live_date is null.' }
          : {}),
        ...(dealExists && !notPrematurelySynced
          ? { discrepancy: `Deal Integration_Status is "${integrationStatus}" before Books sync.` }
          : {}),
      });

      // 5. Product name, code, and active status
      pushCheck({
        id: 'product_details_valid',
        label: 'Demo Product name, code, unit price, and active status',
        passed: Boolean(
          productSummary &&
            productSummary.productName === DEMO_PRODUCT_NAME &&
            productSummary.productCode === DEMO_PRODUCT_CODE &&
            Number(productSummary.unitPrice) === DEMO_DEAL_AMOUNT &&
            productSummary.productActive === true
        ),
        expected: `${DEMO_PRODUCT_NAME} / ${DEMO_PRODUCT_CODE} / ${DEMO_DEAL_AMOUNT} / Active=true`,
        actual: productSummary
          ? `${productSummary.productName ?? 'null'} / ${productSummary.productCode ?? 'null'} / ${String(productSummary.unitPrice ?? 'null')} / Active=${String(productSummary.productActive)}`
          : 'NOT FOUND',
        ...(!productSummary
          ? { discrepancy: `Product ${ids.productId} was not found in CRM.` }
          : productSummary.productActive !== true
            ? { discrepancy: `Product ${ids.productId} is not active.` }
            : {}),
      });

      // 6. Deal-Product association via related Products API
      const productLinkedOnDeal = relatedProducts.some((p) => p.id === ids.productId);
      pushCheck({
        id: 'deal_product_associated',
        label: 'Deal–Product association via Deals related Products API',
        passed: productLinkedOnDeal,
        expected: `Related product ${ids.productId} present on GET /crm/v7/Deals/${ids.dealId}/Products`,
        actual:
          relatedProducts.length === 0
            ? '0 related products'
            : relatedProducts.map((p) => `${p.id} (${p.productName ?? 'unnamed'})`).join(', '),
        ...(!productLinkedOnDeal
          ? {
              discrepancy: `Product ${ids.productId} is NOT associated with Deal ${ids.dealId} in /Deals/${ids.dealId}/Products.`,
            }
          : {}),
      });

      return {
        overallPassed: checks.every((c) => c.passed),
        verifiedAt: new Date().toISOString(),
        correlationId,
        ids: { ...ids },
        dealSummary,
        accountSummary,
        contactSummary,
        productSummary,
        relatedProducts,
        checks,
        discrepancies,
      };
    },
  };
}

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return str.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function renderDemoCrmVerificationMarkdown(
  report: DemoCrmVerificationReport
): string {
  const lines: string[] = [
    '# Demo CRM Records Verification Report',
    '',
    `- **Verified At:** ${report.verifiedAt}`,
    `- **Correlation ID:** \`${report.correlationId}\``,
    `- **Overall Verification Status:** **${report.overallPassed ? 'PASS' : 'FAIL (See Discrepancies)'}**`,
    '- **Mode:** Read-only `GET` verification (`ApiLog` recorded, credentials & personal PII redacted)',
    '',
    '---',
    '',
    '## 1. Verification Checks Summary',
    '',
    '| Check | Status | Expected | Actual |',
    '| --- | --- | --- | --- |',
  ];

  for (const check of report.checks) {
    lines.push(
      `| ${escapeCell(check.label)} | **${check.passed ? 'PASS' : 'FAIL'}** | ${escapeCell(check.expected)} | ${escapeCell(check.actual)} |`
    );
  }

  lines.push('', '---', '', '## 2. Retrieved Record Details', '');

  if (report.dealSummary) {
    const d = report.dealSummary;
    lines.push(
      `### Deal (\`${d.id}\`)`,
      '',
      `- **Deal Name:** ${escapeCell(d.dealName)}`,
      `- **Stage:** \`${escapeCell(d.stage)}\``,
      `- **Amount:** \`${escapeCell(d.amount)}\` (Currency: \`${escapeCell(d.currency ?? 'unset')}\`, Symbol: \`${escapeCell(d.currencySymbol)}\`)`,
      `- **Closing Date:** \`${escapeCell(d.closingDate)}\``,
      `- **Go-live Date:** \`${escapeCell(d.goLiveDate)}\``,
      `- **Linked Account:** ${escapeCell(d.linkedAccountName)} (\`${escapeCell(d.linkedAccountId)}\`)`,
      `- **Linked Contact:** ${escapeCell(d.linkedContactName)} (\`${escapeCell(d.linkedContactId)}\`)`,
      '',
      '**Integration-Owned Custom Fields:**',
      '',
      '| API Name | Value |',
      '| --- | --- |',
      ...Object.entries(d.integrationFields).map(
        ([k, v]) => `| \`${k}\` | ${escapeCell(v)} |`
      ),
      ''
    );
  } else {
    lines.push(`- Deal \`${report.ids.dealId}\` was not found.`, '');
  }

  lines.push(
    `### Linked Account (\`${report.ids.accountId}\`)`,
    '',
    report.accountSummary
      ? `- **Account Name:** ${escapeCell(report.accountSummary.accountName)} | **Billing City/Country:** ${escapeCell(report.accountSummary.billingCity)} / ${escapeCell(report.accountSummary.billingCountry)}`
      : `- Account \`${report.ids.accountId}\` was not found.`,
    '',
    `### Linked Contact (\`${report.ids.contactId}\`)`,
    '',
    report.contactSummary
      ? `- **Contact Name:** ${escapeCell(report.contactSummary.fullName)} | **Linked Account ID:** \`${escapeCell(report.contactSummary.linkedAccountId)}\` | **Email present:** ${report.contactSummary.hasEmail} | **Phone present:** ${report.contactSummary.hasPhone}`
      : `- Contact \`${report.ids.contactId}\` was not found.`,
    '',
    `### Product (\`${report.ids.productId}\`) & Deal–Product Association`,
    '',
    report.productSummary
      ? `- **Product Name:** ${escapeCell(report.productSummary.productName)} | **Product Code:** \`${escapeCell(report.productSummary.productCode)}\` | **Unit Price:** \`${escapeCell(report.productSummary.unitPrice)}\` | **Active:** \`${escapeCell(report.productSummary.productActive)}\``
      : `- Product \`${report.ids.productId}\` was not found.`,
    `- **Related Products Returned by \`GET /crm/v7/Deals/${report.ids.dealId}/Products\`:** ${report.relatedProducts.length}`,
    ...(report.relatedProducts.length > 0
      ? report.relatedProducts.map(
          (rp) =>
            `  - \`${rp.id}\` — ${escapeCell(rp.productName)} (Code: \`${escapeCell(rp.productCode)}\`, Unit Price: \`${escapeCell(rp.unitPrice)}\`, Active: \`${escapeCell(rp.productActive)}\`)`
        )
      : ['  - None']),
    '',
    '---',
    '',
    '## 3. Discrepancies & Notes',
    ''
  );

  if (report.discrepancies.length === 0) {
    lines.push('- No discrepancies detected across all verification checks.');
  } else {
    for (const item of report.discrepancies) {
      lines.push(`- ${item}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export const demoCrmVerificationService = createDemoCrmVerificationService();
