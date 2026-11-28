import crypto from 'node:crypto';
import {
  createBooksClient,
  type BooksContactDiscoveryRecord,
  type BooksItemDiscoveryRecord,
} from '../books/booksClient';
import {
  createCrmClient,
  type CrmFieldMetadata,
  type CrmModuleName,
  type CrmRecord,
} from '../crm/crmClient';

export interface DiscoveryClients {
  crm: Pick<ReturnType<typeof createCrmClient>, 'getModuleFieldsMetadata' | 'listModuleRecords'>;
  books: Pick<
    ReturnType<typeof createBooksClient>,
    'listContactsForDiscovery' | 'listItemsForDiscovery'
  >;
}

export interface CustomerMatchCandidateReport {
  crmModule: 'Accounts' | 'Contacts';
  crmId: string;
  crmName: string;
  booksContactId: string;
  booksContactName: string;
  matchBasis: 'exact_name' | 'company_name' | 'partial_name';
}

export interface ProductMatchCandidateReport {
  crmProductId: string;
  crmProductName: string;
  crmProductCode: string | null;
  crmUnitPrice: unknown;
  booksItemId: string;
  booksItemName: string;
  booksItemType: string | null;
  booksRate: number | string | null;
  matchBasis: 'exact_sku' | 'exact_name' | 'partial_name';
}

export interface DealSampleSummary {
  id: string;
  values: Record<string, unknown>;
}

export interface ZohoDiscoveryReport {
  generatedAt: string;
  correlationId: string;
  organizationId: string | null;
  crmMetadata: Record<CrmModuleName, CrmFieldMetadata[]>;
  selectedFieldsByModule: Record<CrmModuleName, string[]>;
  dealStagesFromMetadata: Array<{ displayValue: string; actualValue: string }>;
  dealCounts: {
    totalScanned: number;
    hasMoreBeyondScan: boolean;
    byStage: Record<string, number>;
  };
  dealsSample: DealSampleSummary[];
  accountsSample: Array<{ id: string; name: string; values: Record<string, unknown> }>;
  contactsSample: Array<{ id: string; name: string; values: Record<string, unknown> }>;
  productsSample: Array<{ id: string; name: string; values: Record<string, unknown> }>;
  booksContacts: BooksContactDiscoveryRecord[];
  booksItems: BooksItemDiscoveryRecord[];
  customerMatchCandidates: CustomerMatchCandidateReport[];
  productMatchCandidates: ProductMatchCandidateReport[];
}

const STANDARD_DESIRED_FIELDS: Record<CrmModuleName, string[]> = {
  Deals: [
    'Deal_Name',
    'Stage',
    'Amount',
    'Closing_Date',
    'Account_Name',
    'Contact_Name',
    'Owner',
    'Modified_Time',
    'Created_Time',
    'Currency',
    'Type',
    'Pipeline',
  ],
  Accounts: [
    'Account_Name',
    'Account_Number',
    'Account_Type',
    'Industry',
    'Owner',
    'Modified_Time',
    'Currency',
  ],
  Contacts: [
    'Full_Name',
    'First_Name',
    'Last_Name',
    'Account_Name',
    'Owner',
    'Modified_Time',
  ],
  Products: [
    'Product_Name',
    'Product_Code',
    'Product_Active',
    'Unit_Price',
    'Tax',
    'Product_Category',
    'Usage_Unit',
    'Modified_Time',
  ],
};

const RELEVANT_KEYWORD_PATTERN =
  /(go_?live|golive|live|zoho|books|invoice|sales_?order|sync|integration|milestone|vat|tax|trn|currency|external|status|payment)/i;

const PII_EXCLUSION_PATTERN =
  /(email|phone|mobile|fax|home_?phone|other_?phone|street|city|zip|postal|address|ssn|passport|birth|dob)/i;

function selectFieldsFromMetadata(
  moduleName: CrmModuleName,
  metadata: CrmFieldMetadata[]
): string[] {
  const byApiName = new Map(metadata.map((f) => [f.apiName, f]));
  const selected = new Set<string>();

  for (const candidate of STANDARD_DESIRED_FIELDS[moduleName]) {
    if (byApiName.has(candidate)) {
      selected.add(candidate);
    }
  }

  for (const field of metadata) {
    if (PII_EXCLUSION_PATTERN.test(field.apiName) || PII_EXCLUSION_PATTERN.test(field.fieldLabel)) {
      continue;
    }
    if (
      field.customField ||
      RELEVANT_KEYWORD_PATTERN.test(field.apiName) ||
      RELEVANT_KEYWORD_PATTERN.test(field.fieldLabel)
    ) {
      selected.add(field.apiName);
    }
  }

  return Array.from(selected).slice(0, 50);
}

function formatLookupValue(val: unknown): unknown {
  if (val === null || val === undefined) {
    return null;
  }
  if (typeof val === 'object' && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if (obj.name !== undefined || obj.id !== undefined) {
      return {
        ...(obj.id !== undefined ? { id: String(obj.id) } : {}),
        ...(obj.name !== undefined ? { name: String(obj.name) } : {}),
      };
    }
  }
  return val;
}

function sanitizeRecordValues(record: CrmRecord, selectedFields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of selectedFields) {
    if (PII_EXCLUSION_PATTERN.test(field)) {
      continue;
    }
    if (record[field] !== undefined) {
      out[field] = formatLookupValue(record[field]);
    }
  }
  return out;
}

function normalizeName(input: string | null | undefined): string {
  return (input ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function extractCrmDisplayName(
  record: CrmRecord,
  preferredFields: string[]
): string {
  for (const field of preferredFields) {
    const val = record[field];
    if (typeof val === 'string' && val.trim() !== '') {
      return val.trim();
    }
  }
  return record.id;
}

function findCustomerMatches(
  accounts: Array<{ id: string; name: string }>,
  contacts: Array<{ id: string; name: string; values: Record<string, unknown> }>,
  booksContacts: BooksContactDiscoveryRecord[]
): CustomerMatchCandidateReport[] {
  const candidates: CustomerMatchCandidateReport[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: CustomerMatchCandidateReport) => {
    const key = `${item.crmModule}:${item.crmId}:${item.booksContactId}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(item);
    }
  };

  for (const acc of accounts) {
    const crmNorm = normalizeName(acc.name);
    if (!crmNorm) continue;

    for (const bc of booksContacts) {
      const bcNameNorm = normalizeName(bc.contactName);
      const bcCompanyNorm = normalizeName(bc.companyName);
      if (crmNorm === bcNameNorm) {
        pushUnique({
          crmModule: 'Accounts',
          crmId: acc.id,
          crmName: acc.name,
          booksContactId: bc.contactId,
          booksContactName: bc.contactName,
          matchBasis: 'exact_name',
        });
      } else if (bcCompanyNorm && crmNorm === bcCompanyNorm) {
        pushUnique({
          crmModule: 'Accounts',
          crmId: acc.id,
          crmName: acc.name,
          booksContactId: bc.contactId,
          booksContactName: bc.contactName,
          matchBasis: 'company_name',
        });
      } else if (
        bcNameNorm.length >= 4 &&
        (crmNorm.includes(bcNameNorm) || bcNameNorm.includes(crmNorm))
      ) {
        pushUnique({
          crmModule: 'Accounts',
          crmId: acc.id,
          crmName: acc.name,
          booksContactId: bc.contactId,
          booksContactName: bc.contactName,
          matchBasis: 'partial_name',
        });
      }
    }
  }

  for (const contact of contacts) {
    const cNorm = normalizeName(contact.name);
    if (!cNorm) continue;
    for (const bc of booksContacts) {
      const bcNameNorm = normalizeName(bc.contactName);
      if (cNorm === bcNameNorm) {
        pushUnique({
          crmModule: 'Contacts',
          crmId: contact.id,
          crmName: contact.name,
          booksContactId: bc.contactId,
          booksContactName: bc.contactName,
          matchBasis: 'exact_name',
        });
      }
    }
  }

  return candidates;
}

function findProductMatches(
  crmProducts: Array<{ id: string; name: string; values: Record<string, unknown> }>,
  booksItems: BooksItemDiscoveryRecord[]
): ProductMatchCandidateReport[] {
  const candidates: ProductMatchCandidateReport[] = [];

  for (const prod of crmProducts) {
    const prodNorm = normalizeName(prod.name);
    const prodCode =
      typeof prod.values.Product_Code === 'string' && prod.values.Product_Code.trim() !== ''
        ? prod.values.Product_Code.trim()
        : null;

    for (const item of booksItems) {
      const itemNorm = normalizeName(item.name);
      let matchBasis: ProductMatchCandidateReport['matchBasis'] | null = null;

      if (prodCode && item.sku && prodCode.toLowerCase() === item.sku.toLowerCase()) {
        matchBasis = 'exact_sku';
      } else if (prodNorm && itemNorm && prodNorm === itemNorm) {
        matchBasis = 'exact_name';
      } else if (
        prodNorm.length >= 4 &&
        itemNorm.length >= 4 &&
        (prodNorm.includes(itemNorm) || itemNorm.includes(prodNorm))
      ) {
        matchBasis = 'partial_name';
      }

      if (matchBasis) {
        candidates.push({
          crmProductId: prod.id,
          crmProductName: prod.name,
          crmProductCode: prodCode,
          crmUnitPrice: prod.values.Unit_Price ?? null,
          booksItemId: item.itemId,
          booksItemName: item.name,
          booksItemType: item.itemType,
          booksRate: item.rate,
          matchBasis,
        });
      }
    }
  }

  return candidates;
}

export function createDiscoveryService(
  clients: DiscoveryClients = {
    crm: createCrmClient(),
    books: createBooksClient(),
  }
) {
  return {
    async runDiscovery(
      correlationId: string = crypto.randomUUID()
    ): Promise<ZohoDiscoveryReport> {
      const modules: CrmModuleName[] = ['Deals', 'Accounts', 'Contacts', 'Products'];

      const metadataResponses = await Promise.all(
        modules.map((mod) => clients.crm.getModuleFieldsMetadata(mod, { correlationId }))
      );

      const crmMetadata = {
        Deals: metadataResponses[0].data,
        Accounts: metadataResponses[1].data,
        Contacts: metadataResponses[2].data,
        Products: metadataResponses[3].data,
      };

      const selectedFieldsByModule: Record<CrmModuleName, string[]> = {
        Deals: selectFieldsFromMetadata('Deals', crmMetadata.Deals),
        Accounts: selectFieldsFromMetadata('Accounts', crmMetadata.Accounts),
        Contacts: selectFieldsFromMetadata('Contacts', crmMetadata.Contacts),
        Products: selectFieldsFromMetadata('Products', crmMetadata.Products),
      };

      // Fetch up to 10 sample records per module + Books data in parallel
      const [
        dealsRes,
        accountsRes,
        contactsRes,
        productsRes,
        booksContactsRes,
        booksItemsRes,
      ] = await Promise.all([
        clients.crm.listModuleRecords('Deals', selectedFieldsByModule.Deals, {
          perPage: 10,
          correlationId,
        }),
        clients.crm.listModuleRecords('Accounts', selectedFieldsByModule.Accounts, {
          perPage: 10,
          correlationId,
        }),
        clients.crm.listModuleRecords('Contacts', selectedFieldsByModule.Contacts, {
          perPage: 10,
          correlationId,
        }),
        clients.crm.listModuleRecords('Products', selectedFieldsByModule.Products, {
          perPage: 10,
          correlationId,
        }),
        clients.books.listContactsForDiscovery({ perPage: 50, correlationId }),
        clients.books.listItemsForDiscovery({ perPage: 50, correlationId }),
      ]);

      // Scan deal stages & counts (read-only, up to 5 pages x 200 records)
      const stageApiField = crmMetadata.Deals.find((f) => f.apiName === 'Stage');
      const dealCountFields = stageApiField ? ['id', 'Stage'] : ['id'];
      const byStage: Record<string, number> = {};
      let totalScanned = 0;
      let hasMoreBeyondScan = false;

      for (let page = 1; page <= 5; page++) {
        const pageRes = await clients.crm.listModuleRecords('Deals', dealCountFields, {
          perPage: 200,
          page,
          correlationId,
        });
        for (const rec of pageRes.data.records) {
          totalScanned += 1;
          const stageName =
            typeof rec.Stage === 'string' && rec.Stage.trim() !== ''
              ? rec.Stage.trim()
              : 'Unspecified';
          byStage[stageName] = (byStage[stageName] ?? 0) + 1;
        }
        if (!pageRes.data.moreRecords) {
          hasMoreBeyondScan = false;
          break;
        }
        if (page === 5) {
          hasMoreBeyondScan = true;
        }
      }

      const dealsSample: DealSampleSummary[] = dealsRes.data.records.map((rec) => ({
        id: rec.id,
        values: sanitizeRecordValues(rec, selectedFieldsByModule.Deals),
      }));

      const accountsSample = accountsRes.data.records.map((rec) => ({
        id: rec.id,
        name: extractCrmDisplayName(rec, ['Account_Name']),
        values: sanitizeRecordValues(rec, selectedFieldsByModule.Accounts),
      }));

      const contactsSample = contactsRes.data.records.map((rec) => ({
        id: rec.id,
        name: extractCrmDisplayName(rec, ['Full_Name', 'Last_Name', 'First_Name']),
        values: sanitizeRecordValues(rec, selectedFieldsByModule.Contacts),
      }));

      const productsSample = productsRes.data.records.map((rec) => ({
        id: rec.id,
        name: extractCrmDisplayName(rec, ['Product_Name']),
        values: sanitizeRecordValues(rec, selectedFieldsByModule.Products),
      }));

      const customerMatchCandidates = findCustomerMatches(
        accountsSample,
        contactsSample,
        booksContactsRes.data
      );
      const productMatchCandidates = findProductMatches(productsSample, booksItemsRes.data);

      return {
        generatedAt: new Date().toISOString(),
        correlationId,
        organizationId: booksContactsRes.organizationId ?? booksItemsRes.organizationId,
        crmMetadata,
        selectedFieldsByModule,
        dealStagesFromMetadata: stageApiField?.picklistValues ?? [],
        dealCounts: {
          totalScanned,
          hasMoreBeyondScan,
          byStage,
        },
        dealsSample,
        accountsSample,
        contactsSample,
        productsSample,
        booksContacts: booksContactsRes.data,
        booksItems: booksItemsRes.data,
        customerMatchCandidates,
        productMatchCandidates,
      };
    },
  };
}

function escapeCell(value: unknown): string {
  if (value === null || value === undefined) return '—';
  const str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return str.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function renderCustomFieldsTable(moduleName: CrmModuleName, fields: CrmFieldMetadata[]): string {
  const custom = fields.filter((f) => f.customField);
  if (custom.length === 0) {
    return `- **${moduleName}:** No custom fields found (` + `\`custom_field === true\`` + `).\n`;
  }

  const lines = [
    `#### ${moduleName} Custom Fields (${custom.length})`,
    '',
    '| Display Label | API Name | Data Type | Required | Read-Only |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const f of custom) {
    lines.push(
      `| ${escapeCell(f.fieldLabel)} | \`${f.apiName}\` | \`${f.dataType}\` | ${f.required} | ${f.readOnly} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

function renderAllFieldsSummary(moduleName: CrmModuleName, fields: CrmFieldMetadata[]): string {
  const lines = [
    `<details>`,
    `<summary>${moduleName} — All ${fields.length} Metadata Fields (Click to expand)</summary>`,
    '',
    '| Display Label | API Name | Data Type | Custom | Required |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const f of fields) {
    lines.push(
      `| ${escapeCell(f.fieldLabel)} | \`${f.apiName}\` | \`${f.dataType}\` | ${f.customField} | ${f.required} |`
    );
  }
  lines.push('', '</details>', '');
  return lines.join('\n');
}

function evaluateMissingOrIncompatibleFields(report: ZohoDiscoveryReport): string[] {
  const findings: string[] = [];
  const dealFields = report.crmMetadata.Deals;
  const accountFields = report.crmMetadata.Accounts;
  const productFields = report.crmMetadata.Products;

  const findByPattern = (fields: CrmFieldMetadata[], re: RegExp) =>
    fields.filter((f) => re.test(f.apiName) || re.test(f.fieldLabel));

  const goLiveMatches = findByPattern(dealFields, /go[_\s-]?live/i);
  if (goLiveMatches.length === 0) {
    findings.push(
      '- **Deals — Go-Live Date:** No field matching `go_live` / `Go-Live` found in Deals metadata. Needed to compute Final Milestone due date (`goLiveDate + 90 days`).'
    );
  } else {
    findings.push(
      `- **Deals — Go-Live Date:** Found ${goLiveMatches.map((f) => `\`${f.apiName}\` ("${f.fieldLabel}", \`${f.dataType}\`)`).join(', ')}.`
    );
  }

  const taxAccountMatches = findByPattern(accountFields, /\b(trn|vat|tax)\b/i);
  if (taxAccountMatches.length === 0) {
    findings.push(
      '- **Accounts — Tax / TRN ID:** No TRN/VAT/Tax ID custom field found in CRM Accounts metadata; customer matching will rely on Account Name / Contact Name unless a TRN field is added.'
    );
  } else {
    findings.push(
      `- **Accounts — Tax / TRN ID:** Found ${taxAccountMatches.map((f) => `\`${f.apiName}\` ("${f.fieldLabel}", \`${f.dataType}\`)`).join(', ')}.`
    );
  }

  const dealSyncMatches = findByPattern(
    dealFields,
    /(zoho|books|sales[_\s-]?order|invoice|sync|integration)/i
  );
  if (dealSyncMatches.length === 0) {
    findings.push(
      '- **Deals — Integration Status / Books Reference Fields:** No custom integration/sync fields detected on CRM Deals; sync state will live solely in PostgreSQL unless write-back fields are added.'
    );
  } else {
    findings.push(
      `- **Deals — Custom Integration Fields:** Found ${dealSyncMatches.map((f) => `\`${f.apiName}\` ("${f.fieldLabel}", \`${f.dataType}\`)`).join(', ')}.`
    );
  }

  const productTaxMatches = findByPattern(productFields, /\b(tax|vat|books|zoho|sku)\b/i);
  if (productTaxMatches.length > 0) {
    findings.push(
      `- **Products — Tax / Catalog Fields:** Found ${productTaxMatches.map((f) => `\`${f.apiName}\` ("${f.fieldLabel}", \`${f.dataType}\`)`).join(', ')}.`
    );
  }

  if (report.booksItems.length === 0) {
    findings.push(
      '- **Zoho Books Items:** No items found in Books organization; items must exist in Zoho Books before `ProductMapping` can be populated.'
    );
  }

  if (report.booksContacts.length === 0) {
    findings.push(
      '- **Zoho Books Contacts:** No contacts found in Books organization; customer sync will create new Books contacts or wait for existing contacts to be seeded.'
    );
  }

  return findings;
}

export function renderDiscoveryMarkdown(report: ZohoDiscoveryReport): string {
  const lines: string[] = [
    '# Zoho CRM & Zoho Books Data Discovery Report',
    '',
    `- **Generated At:** ${report.generatedAt}`,
    `- **Correlation ID:** \`${report.correlationId}\``,
    `- **Zoho Books Organization ID:** \`${report.organizationId ?? 'unconfigured'}\``,
    '- **Scope & Security:** Read-only metadata & sample discovery; tokens, secrets, and personal contact PII (emails, phones, addresses) are excluded.',
    '',
    '---',
    '',
    '## 1. Custom Fields Identified (Exact Zoho API Names)',
    '',
    renderCustomFieldsTable('Deals', report.crmMetadata.Deals),
    renderCustomFieldsTable('Accounts', report.crmMetadata.Accounts),
    renderCustomFieldsTable('Contacts', report.crmMetadata.Contacts),
    renderCustomFieldsTable('Products', report.crmMetadata.Products),
    '---',
    '',
    '## 2. Deal Stages & Existing Deal Counts',
    '',
    `- **Total Deals Scanned:** ${report.dealCounts.totalScanned}${report.dealCounts.hasMoreBeyondScan ? '+' : ''}`,
    '',
    '### Actual Deal Counts by Stage',
    '',
    '| Stage | Count |',
    '| --- | ---: |',
  ];

  const stageCountsEntries = Object.entries(report.dealCounts.byStage);
  if (stageCountsEntries.length === 0) {
    lines.push('| *(No deals found)* | 0 |');
  } else {
    for (const [stage, count] of stageCountsEntries) {
      lines.push(`| ${escapeCell(stage)} | ${count} |`);
    }
  }

  lines.push('', '### Configured `Stage` Picklist Values (from CRM Metadata)', '');
  if (report.dealStagesFromMetadata.length === 0) {
    lines.push('- No picklist values returned on `Deals.Stage`.');
  } else {
    lines.push('| Display Value | Actual Value |', '| --- | --- |');
    for (const opt of report.dealStagesFromMetadata) {
      lines.push(`| ${escapeCell(opt.displayValue)} | \`${escapeCell(opt.actualValue)}\` |`);
    }
  }

  lines.push(
    '',
    '---',
    '',
    `## 3. Sample CRM Deals (${report.dealsSample.length} fetched)`,
    ''
  );

  if (report.dealsSample.length === 0) {
    lines.push('No CRM Deals found.', '');
  } else {
    const dealCols = report.selectedFieldsByModule.Deals.filter((field) =>
      report.dealsSample.some((d) => d.values[field] !== undefined && d.values[field] !== null)
    );
    lines.push(
      `| Deal ID | ${dealCols.map((c) => `\`${c}\``).join(' | ')} |`,
      `| --- | ${dealCols.map(() => '---').join(' | ')} |`
    );
    for (const deal of report.dealsSample) {
      lines.push(
        `| \`${deal.id}\` | ${dealCols.map((c) => escapeCell(deal.values[c])).join(' | ')} |`
      );
    }
    lines.push('');
  }

  lines.push(
    '---',
    '',
    '## 4. CRM Accounts, Contacts & Products (Names & IDs)',
    '',
    `### CRM Accounts (${report.accountsSample.length})`,
    ''
  );
  if (report.accountsSample.length === 0) {
    lines.push('No CRM Accounts found.', '');
  } else {
    lines.push('| Account ID | Account Name | Currency |', '| --- | --- | --- |');
    for (const acc of report.accountsSample) {
      lines.push(
        `| \`${acc.id}\` | ${escapeCell(acc.name)} | ${escapeCell(acc.values.Currency)} |`
      );
    }
    lines.push('');
  }

  lines.push(`### CRM Contacts (${report.contactsSample.length})`, '');
  if (report.contactsSample.length === 0) {
    lines.push('No CRM Contacts found.', '');
  } else {
    lines.push('| Contact ID | Contact Name | Associated Account |', '| --- | --- | --- |');
    for (const c of report.contactsSample) {
      lines.push(
        `| \`${c.id}\` | ${escapeCell(c.name)} | ${escapeCell(c.values.Account_Name)} |`
      );
    }
    lines.push('');
  }

  lines.push(`### CRM Products (${report.productsSample.length})`, '');
  if (report.productsSample.length === 0) {
    lines.push('No CRM Products found.', '');
  } else {
    lines.push(
      '| Product ID | Product Name | Product Code | Unit Price | Active |',
      '| --- | --- | --- | --- | --- |'
    );
    for (const p of report.productsSample) {
      lines.push(
        `| \`${p.id}\` | ${escapeCell(p.name)} | ${escapeCell(p.values.Product_Code)} | ${escapeCell(p.values.Unit_Price)} | ${escapeCell(p.values.Product_Active)} |`
      );
    }
    lines.push('');
  }

  lines.push(
    '---',
    '',
    '## 5. Zoho Books Contacts & Items',
    '',
    `### Books Contacts (${report.booksContacts.length})`,
    ''
  );
  if (report.booksContacts.length === 0) {
    lines.push('No Zoho Books Contacts found.', '');
  } else {
    lines.push(
      '| Contact ID | Contact Name | Company Name | Type | Status | Currency | Has Tax ID |',
      '| --- | --- | --- | --- | --- | --- | --- |'
    );
    for (const bc of report.booksContacts) {
      lines.push(
        `| \`${bc.contactId}\` | ${escapeCell(bc.contactName)} | ${escapeCell(bc.companyName)} | ${escapeCell(bc.contactType)} | ${escapeCell(bc.status)} | ${escapeCell(bc.currencyCode)} | ${bc.hasTaxId} |`
      );
    }
    lines.push('');
  }

  lines.push(`### Books Items (${report.booksItems.length})`, '');
  if (report.booksItems.length === 0) {
    lines.push('No Zoho Books Items found.', '');
  } else {
    lines.push(
      '| Item ID | Name | SKU | Item Type | Product Type | Rate | Tax | Status |',
      '| --- | --- | --- | --- | --- | ---: | --- | --- |'
    );
    for (const item of report.booksItems) {
      const taxLabel = item.taxName
        ? `${item.taxName}${item.taxPercentage !== null ? ` (${item.taxPercentage}%)` : ''}`
        : null;
      lines.push(
        `| \`${item.itemId}\` | ${escapeCell(item.name)} | ${escapeCell(item.sku)} | ${escapeCell(item.itemType)} | ${escapeCell(item.productType)} | ${escapeCell(item.rate)} | ${escapeCell(taxLabel)} | ${escapeCell(item.status)} |`
      );
    }
    lines.push('');
  }

  lines.push(
    '---',
    '',
    '## 6. Matching Candidates & Gap Analysis',
    '',
    `### Customer Matching Candidates (${report.customerMatchCandidates.length})`,
    ''
  );
  if (report.customerMatchCandidates.length === 0) {
    lines.push('No automatic name matches found between sampled CRM Accounts/Contacts and Books Contacts.', '');
  } else {
    lines.push(
      '| CRM Module | CRM ID | CRM Name | Books Contact ID | Books Contact Name | Basis |',
      '| --- | --- | --- | --- | --- | --- |'
    );
    for (const m of report.customerMatchCandidates) {
      lines.push(
        `| ${m.crmModule} | \`${m.crmId}\` | ${escapeCell(m.crmName)} | \`${m.booksContactId}\` | ${escapeCell(m.booksContactName)} | \`${m.matchBasis}\` |`
      );
    }
    lines.push('');
  }

  lines.push(`### CRM Product → Books Item Mapping Candidates (${report.productMatchCandidates.length})`, '');
  if (report.productMatchCandidates.length === 0) {
    lines.push('No automatic matches found between sampled CRM Products and Books Items.', '');
  } else {
    lines.push(
      '| CRM Product ID | CRM Product Name | Books Item ID | Books Item Name | Books Rate | Basis |',
      '| --- | --- | --- | --- | ---: | --- |'
    );
    for (const pm of report.productMatchCandidates) {
      lines.push(
        `| \`${pm.crmProductId}\` | ${escapeCell(pm.crmProductName)} | \`${pm.booksItemId}\` | ${escapeCell(pm.booksItemName)} | ${escapeCell(pm.booksRate)} | \`${pm.matchBasis}\` |`
      );
    }
    lines.push('');
  }

  lines.push('### Missing or Incompatible Fields', '');
  lines.push(...evaluateMissingOrIncompatibleFields(report), '');

  const dealCustomApis = report.crmMetadata.Deals.filter((f) => f.customField).map(
    (f) => `\`${f.apiName}\` (${f.fieldLabel})`
  );
  const goLiveCandidate =
    report.crmMetadata.Deals.find((f) => /go[_\s-]?live/i.test(f.apiName) || /go[_\s-]?live/i.test(f.fieldLabel))
      ?.apiName ?? '<confirm_or_add_go_live_date_api_name>';

  lines.push(
    '---',
    '',
    '## 7. Recommended Field Mapping for Integration',
    '',
    '| Complyance Model Field | Source (Zoho CRM API Name) | Target (Zoho Books Field) | Notes |',
    '| --- | --- | --- | --- |',
    '| `Customer.crmCustomerId` | `Accounts.id` (from `Deals.Account_Name.id`) | `contact_id` (via matching/creation) | Use `CustomerMatchCandidate` when ambiguous |',
    '| `Customer.name` | `Accounts.Account_Name` | `contact_name` / `company_name` | Normalized name match against Books Contacts |',
    '| `Deal.crmDealId` | `Deals.id` | `SalesOrder.reference_number` | Unique CRM deal key |',
    '| `Deal.title` | `Deals.Deal_Name` | `SalesOrder.notes` / line description | Human-readable deal title |',
    '| `Deal.stage` | `Deals.Stage` | Triggers workflow on Closed Won / Go-Live | Driven by CRM metadata picklist values |',
    '| `Deal.dealValue` | `Deals.Amount` | Pre-VAT subtotal (`Decimal(18,2)`) | VAT calculated via `financialCalculator` |',
    '| `Deal.currency` | `Deals.Currency` (fallback `AED`) | `currency_code` | Default `AED` |',
    `| \`Deal.goLiveDate\` | \`Deals.${goLiveCandidate}\` | Final milestone due date basis | \`goLiveDate + 90\` calendar days |`,
    '| `ProductMapping` | `Products.id` (`DealProduct.crmProductId`) | `Items.item_id` | Explicit mapping required before Sales Order sync |',
    '',
    ...(dealCustomApis.length > 0
      ? [`**Detected CRM Deals Custom Fields:** ${dealCustomApis.join(', ')}`, '']
      : []),
    '---',
    '',
    '## 8. Available Module Fields Reference (from Zoho CRM Metadata)',
    '',
    renderAllFieldsSummary('Deals', report.crmMetadata.Deals),
    renderAllFieldsSummary('Accounts', report.crmMetadata.Accounts),
    renderAllFieldsSummary('Contacts', report.crmMetadata.Contacts),
    renderAllFieldsSummary('Products', report.crmMetadata.Products)
  );

  return lines.join('\n');
}

export const discoveryService = createDiscoveryService();
