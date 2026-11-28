import crypto from 'node:crypto';
import {
  createCrmClient,
  type CrmFieldMetadata,
  type CrmModuleName,
  type CrmRecord,
} from '../crm/crmClient';

export const DEMO_SEED_MARKER = 'COMPLYANCE_DEMO_SEED_V1';
export const DUAL_INVOICE_DEMO_SEED_MARKER = 'COMPLYANCE_DUAL_INVOICE_DEMO_V1';

export const DEMO_ACCOUNT_NAME = 'Complyance Demo Technologies';
export const DEMO_CONTACT_FIRST_NAME = 'Alex';
export const DEMO_CONTACT_LAST_NAME = 'Morgan';
export const DEMO_CONTACT_EMAIL = 'alex.morgan.demo@complyance-demo.invalid';
export const DEMO_CONTACT_PHONE = '+971-50-000-0199';
export const DEMO_PRODUCT_NAME = 'ERP Implementation Services';
export const DEMO_PRODUCT_CODE = 'COMPLY-DEMO-ERP-001';
export const DEMO_DEAL_NAME = 'Complyance ERP Implementation — Demo';
export const DEMO_DEAL_AMOUNT = 120000;
export const DEMO_DEAL_CLOSING_DATE = '2026-11-28';
export const DEMO_DEAL_GO_LIVE_DATE = '2026-12-15T09:00:00+04:00';

export const DUAL_INVOICE_ACCOUNT_NAME = 'Complyance Dual-Invoice Sandbox LLC';
export const DUAL_INVOICE_CONTACT_FIRST_NAME = 'Jordan';
export const DUAL_INVOICE_CONTACT_LAST_NAME = 'Taylor';
export const DUAL_INVOICE_CONTACT_EMAIL = 'jordan.taylor.dual@complyance-demo.invalid';
export const DUAL_INVOICE_CONTACT_PHONE = '+971-50-000-0299';
export const DUAL_INVOICE_DEAL_NAME = 'Complyance Dual-Invoice Demo — Historical Go-Live';
export const DUAL_INVOICE_DEAL_AMOUNT = 120000;
export const DUAL_INVOICE_DEAL_CLOSING_DATE = '2026-10-15';
export const DUAL_INVOICE_DEAL_GO_LIVE_DATE = '2026-11-01T09:00:00+04:00';

export type SeedOperationAction = 'CREATE' | 'REUSE_EXISTING' | 'ASSOCIATE' | 'ALREADY_ASSOCIATED';

export interface PlannedSeedOperation {
  step: number;
  module: 'Accounts' | 'Contacts' | 'Products' | 'Deals' | 'Deals/Products';
  action: SeedOperationAction;
  existingOrCreatedId: string | null;
  searchCriteria: string;
  validatedFieldNames: string[];
  notes?: string;
}

export interface DemoSeedReport {
  mode: 'DRY_RUN' | 'EXECUTED';
  marker: string;
  executedAt: string;
  correlationId: string;
  metadataVerifiedModules: CrmModuleName[];
  productAssociationStrategy: 'DEAL_PRODUCT_DETAILS_SUBFORM' | 'DEAL_PRODUCTS_RELATED_LIST';
  selectedIntegrationStatus: string | null;
  selectedProductCategory: string | null;
  records: {
    accountId: string | null;
    contactId: string | null;
    productId: string | null;
    dealId: string | null;
    productAssociated: boolean;
  };
  operations: PlannedSeedOperation[];
}

export type DemoSeederCrmClient = Pick<
  ReturnType<typeof createCrmClient>,
  | 'getModuleFieldsMetadata'
  | 'searchModuleRecords'
  | 'getDealRelatedProducts'
  | 'createModuleRecord'
  | 'associateDealProduct'
>;

function hasMarkerOrExactName(
  record: CrmRecord,
  expectedField: string,
  expectedValue: string,
  marker: string = DEMO_SEED_MARKER
): boolean {
  const description = typeof record.Description === 'string' ? record.Description : '';
  if (description.includes(marker)) {
    return true;
  }
  return record[expectedField] === expectedValue;
}

function filterPayloadToValidMetadataFields(
  moduleName: CrmModuleName,
  candidatePayload: Record<string, unknown>,
  metadata: CrmFieldMetadata[]
): Record<string, unknown> {
  const fieldsByName = new Map(metadata.map((f) => [f.apiName, f]));
  const filtered: Record<string, unknown> = {};

  for (const [apiName, value] of Object.entries(candidatePayload)) {
    if (value === undefined) continue;
    const fieldMeta = fieldsByName.get(apiName);
    if (!fieldMeta) {
      throw new Error(
        `Field "${apiName}" does not exist in Zoho CRM ${moduleName} metadata`
      );
    }
    if (fieldMeta.readOnly) {
      continue;
    }
    filtered[apiName] = value;
  }

  return filtered;
}

function pickInitialIntegrationStatus(dealMetadata: CrmFieldMetadata[]): string | null {
  const field = dealMetadata.find((f) => f.apiName === 'Integration_Status');
  if (!field || field.picklistValues.length === 0) {
    return null;
  }

  const preferredOrder = ['Pending', 'Not Synced', 'Unprocessed', 'New', 'Ready'];
  for (const preferred of preferredOrder) {
    const match = field.picklistValues.find(
      (opt) => opt.actualValue.toLowerCase() === preferred.toLowerCase()
    );
    if (match) {
      return match.actualValue;
    }
  }

  const nonSynced = field.picklistValues.find(
    (opt) => !/synced|complete|success/i.test(opt.actualValue) && !/^-?none-?$/i.test(opt.actualValue)
  );
  return nonSynced?.actualValue ?? null;
}

function pickProductCategory(productMetadata: CrmFieldMetadata[]): string | null {
  const field = productMetadata.find((f) => f.apiName === 'Product_Category');
  if (!field || field.picklistValues.length === 0) {
    return null;
  }

  const preferred = ['Services', 'Software', 'Hardware'];
  for (const name of preferred) {
    const match = field.picklistValues.find(
      (opt) => opt.actualValue.toLowerCase() === name.toLowerCase()
    );
    if (match) return match.actualValue;
  }

  const nonNone = field.picklistValues.find((opt) => !/^-?none-?$/i.test(opt.actualValue));
  return nonNone?.actualValue ?? null;
}

function assertStageOptionExists(dealMetadata: CrmFieldMetadata[], stageValue: string): void {
  const stageField = dealMetadata.find((f) => f.apiName === 'Stage');
  if (!stageField) {
    throw new Error('Deals metadata is missing required Stage field');
  }
  if (
    stageField.picklistValues.length > 0 &&
    !stageField.picklistValues.some((opt) => opt.actualValue === stageValue)
  ) {
    throw new Error(`Stage "${stageValue}" is not present in Zoho CRM Deals.Stage picklist`);
  }
}

export function createDemoSeeder(crm: DemoSeederCrmClient = createCrmClient()) {
  return {
    async seedDemoRecords(options: {
      execute?: boolean;
      dualInvoiceDemo?: boolean;
      correlationId?: string;
    } = {}): Promise<DemoSeedReport> {
      const execute = Boolean(options.execute);
      const dualInvoiceDemo = Boolean(options.dualInvoiceDemo);
      const profile = dualInvoiceDemo
        ? {
            marker: DUAL_INVOICE_DEMO_SEED_MARKER,
            accountName: DUAL_INVOICE_ACCOUNT_NAME,
            contactFirstName: DUAL_INVOICE_CONTACT_FIRST_NAME,
            contactLastName: DUAL_INVOICE_CONTACT_LAST_NAME,
            contactEmail: DUAL_INVOICE_CONTACT_EMAIL,
            contactPhone: DUAL_INVOICE_CONTACT_PHONE,
            dealName: DUAL_INVOICE_DEAL_NAME,
            dealAmount: DUAL_INVOICE_DEAL_AMOUNT,
            closingDate: DUAL_INVOICE_DEAL_CLOSING_DATE,
            goLiveDate: DUAL_INVOICE_DEAL_GO_LIVE_DATE,
            dealDescription: `Fake dual-invoice demo deal with historical Go-live date [${DUAL_INVOICE_DEMO_SEED_MARKER}]`,
          }
        : {
            marker: DEMO_SEED_MARKER,
            accountName: DEMO_ACCOUNT_NAME,
            contactFirstName: DEMO_CONTACT_FIRST_NAME,
            contactLastName: DEMO_CONTACT_LAST_NAME,
            contactEmail: DEMO_CONTACT_EMAIL,
            contactPhone: DEMO_CONTACT_PHONE,
            dealName: DEMO_DEAL_NAME,
            dealAmount: DEMO_DEAL_AMOUNT,
            closingDate: DEMO_DEAL_CLOSING_DATE,
            goLiveDate: DEMO_DEAL_GO_LIVE_DATE,
            dealDescription: `Fictional demo deal for AED 120,000 + 5% VAT scenario [${DEMO_SEED_MARKER}]`,
          };
      const correlationId = options.correlationId ?? crypto.randomUUID();
      const modules: CrmModuleName[] = ['Accounts', 'Contacts', 'Products', 'Deals'];

      const metadataResponses = await Promise.all(
        modules.map((mod) => crm.getModuleFieldsMetadata(mod, { correlationId }))
      );

      const metadataByModule: Record<CrmModuleName, CrmFieldMetadata[]> = {
        Accounts: metadataResponses[0].data,
        Contacts: metadataResponses[1].data,
        Products: metadataResponses[2].data,
        Deals: metadataResponses[3].data,
      };

      assertStageOptionExists(metadataByModule.Deals, 'Closed Won');
      const selectedIntegrationStatus = pickInitialIntegrationStatus(metadataByModule.Deals);
      const selectedProductCategory = pickProductCategory(metadataByModule.Products);

      const operations: PlannedSeedOperation[] = [];

      // 1. Account lookup / create
      const accountCriteria = `(Account_Name:equals:${profile.accountName})`;
      const existingAccounts = await crm.searchModuleRecords('Accounts', accountCriteria, {
        correlationId,
      });
      const matchedAccount = existingAccounts.data.records.find((r) =>
        hasMarkerOrExactName(r, 'Account_Name', profile.accountName, profile.marker)
      );

      const accountMetaNames = new Set(metadataByModule.Accounts.map((f) => f.apiName));
      const accountPayload = filterPayloadToValidMetadataFields(
        'Accounts',
        {
          Account_Name: profile.accountName,
          ...(accountMetaNames.has('Billing_City') ? { Billing_City: 'Dubai' } : {}),
          ...(accountMetaNames.has('Billing_Country')
            ? { Billing_Country: 'United Arab Emirates' }
            : {}),
          ...(accountMetaNames.has('Description')
            ? { Description: `Fictional UAE demo account [${profile.marker}]` }
            : {}),
        },
        metadataByModule.Accounts
      );

      let accountId: string | null = matchedAccount?.id ?? null;
      if (matchedAccount) {
        operations.push({
          step: 1,
          module: 'Accounts',
          action: 'REUSE_EXISTING',
          existingOrCreatedId: matchedAccount.id,
          searchCriteria: accountCriteria,
          validatedFieldNames: Object.keys(accountPayload),
        });
      } else {
        if (execute) {
          const created = await crm.createModuleRecord('Accounts', accountPayload, {
            correlationId,
            idempotencyKey: `${profile.marker}:account`,
          });
          accountId = created.data.id;
        }
        operations.push({
          step: 1,
          module: 'Accounts',
          action: 'CREATE',
          existingOrCreatedId: accountId,
          searchCriteria: accountCriteria,
          validatedFieldNames: Object.keys(accountPayload),
        });
      }

      // 2. Contact lookup / create
      const contactCriteria = `(Email:equals:${profile.contactEmail})`;
      const existingContacts = await crm.searchModuleRecords('Contacts', contactCriteria, {
        correlationId,
      });
      const matchedContact = existingContacts.data.records.find((r) =>
        hasMarkerOrExactName(r, 'Email', profile.contactEmail, profile.marker)
      );

      const contactMetaNames = new Set(metadataByModule.Contacts.map((f) => f.apiName));
      const contactPayload = filterPayloadToValidMetadataFields(
        'Contacts',
        {
          First_Name: profile.contactFirstName,
          Last_Name: profile.contactLastName,
          Email: profile.contactEmail,
          ...(contactMetaNames.has('Phone') ? { Phone: profile.contactPhone } : {}),
          ...(accountId ? { Account_Name: { id: accountId } } : {}),
          ...(contactMetaNames.has('Description')
            ? { Description: `Fictional demo contact [${profile.marker}]` }
            : {}),
        },
        metadataByModule.Contacts
      );

      let contactId: string | null = matchedContact?.id ?? null;
      if (matchedContact) {
        operations.push({
          step: 2,
          module: 'Contacts',
          action: 'REUSE_EXISTING',
          existingOrCreatedId: matchedContact.id,
          searchCriteria: contactCriteria,
          validatedFieldNames: Object.keys(contactPayload),
        });
      } else {
        if (execute) {
          const created = await crm.createModuleRecord('Contacts', contactPayload, {
            correlationId,
            idempotencyKey: `${profile.marker}:contact`,
          });
          contactId = created.data.id;
        }
        operations.push({
          step: 2,
          module: 'Contacts',
          action: 'CREATE',
          existingOrCreatedId: contactId,
          searchCriteria: contactCriteria,
          validatedFieldNames: Object.keys(contactPayload),
          ...(!accountId
            ? { notes: 'Will link Account_Name to newly created demo Account ID on --execute' }
            : {}),
        });
      }

      // 3. Product lookup / create (always reuses mapped COMPLY-DEMO-ERP-001)
      const productMetaNames = new Set(metadataByModule.Products.map((f) => f.apiName));
      const productCriteria = productMetaNames.has('Product_Code')
        ? `(Product_Code:equals:${DEMO_PRODUCT_CODE})`
        : `(Product_Name:equals:${DEMO_PRODUCT_NAME})`;

      const existingProducts = await crm.searchModuleRecords('Products', productCriteria, {
        correlationId,
      });
      const matchedProduct = existingProducts.data.records.find((r) =>
        productMetaNames.has('Product_Code')
          ? hasMarkerOrExactName(r, 'Product_Code', DEMO_PRODUCT_CODE, DEMO_SEED_MARKER)
          : hasMarkerOrExactName(r, 'Product_Name', DEMO_PRODUCT_NAME, DEMO_SEED_MARKER)
      );

      const productPayload = filterPayloadToValidMetadataFields(
        'Products',
        {
          Product_Name: DEMO_PRODUCT_NAME,
          ...(productMetaNames.has('Product_Code') ? { Product_Code: DEMO_PRODUCT_CODE } : {}),
          ...(productMetaNames.has('Unit_Price') ? { Unit_Price: profile.dealAmount } : {}),
          ...(productMetaNames.has('Product_Active') ? { Product_Active: true } : {}),
          ...(selectedProductCategory ? { Product_Category: selectedProductCategory } : {}),
          ...(productMetaNames.has('Description')
            ? { Description: `Fictional demo product [${DEMO_SEED_MARKER}]` }
            : {}),
        },
        metadataByModule.Products
      );

      let productId: string | null = matchedProduct?.id ?? null;
      if (matchedProduct) {
        operations.push({
          step: 3,
          module: 'Products',
          action: 'REUSE_EXISTING',
          existingOrCreatedId: matchedProduct.id,
          searchCriteria: productCriteria,
          validatedFieldNames: Object.keys(productPayload),
        });
      } else {
        if (execute) {
          const created = await crm.createModuleRecord('Products', productPayload, {
            correlationId,
            idempotencyKey: `${DEMO_SEED_MARKER}:product`,
          });
          productId = created.data.id;
        }
        operations.push({
          step: 3,
          module: 'Products',
          action: 'CREATE',
          existingOrCreatedId: productId,
          searchCriteria: productCriteria,
          validatedFieldNames: Object.keys(productPayload),
        });
      }

      // 4. Deal lookup / create
      const dealCriteria = `(Deal_Name:equals:${profile.dealName})`;
      const existingDeals = await crm.searchModuleRecords('Deals', dealCriteria, {
        correlationId,
      });
      const matchedDeal = existingDeals.data.records.find((r) =>
        hasMarkerOrExactName(r, 'Deal_Name', profile.dealName, profile.marker)
      );

      const dealMetaNames = new Set(metadataByModule.Deals.map((f) => f.apiName));
      const supportsProductDetailsSubform = dealMetaNames.has('Product_Details');
      const productAssociationStrategy: DemoSeedReport['productAssociationStrategy'] =
        supportsProductDetailsSubform
          ? 'DEAL_PRODUCT_DETAILS_SUBFORM'
          : 'DEAL_PRODUCTS_RELATED_LIST';

      const dealPayload = filterPayloadToValidMetadataFields(
        'Deals',
        {
          Deal_Name: profile.dealName,
          Stage: 'Closed Won',
          Amount: profile.dealAmount,
          Closing_Date: profile.closingDate,
          ...(dealMetaNames.has('Go_live_date') ? { Go_live_date: profile.goLiveDate } : {}),
          ...(accountId ? { Account_Name: { id: accountId } } : {}),
          ...(contactId ? { Contact_Name: { id: contactId } } : {}),
          ...(supportsProductDetailsSubform && productId
            ? {
                Product_Details: [
                  {
                    product: { id: productId },
                    quantity: 1,
                    list_price: profile.dealAmount,
                  },
                ],
              }
            : {}),
          ...(selectedIntegrationStatus && !/synced/i.test(selectedIntegrationStatus)
            ? { Integration_Status: selectedIntegrationStatus }
            : {}),
          ...(dealMetaNames.has('Description')
            ? { Description: profile.dealDescription }
            : {}),
        },
        metadataByModule.Deals
      );

      let dealId: string | null = matchedDeal?.id ?? null;
      if (matchedDeal) {
        operations.push({
          step: 4,
          module: 'Deals',
          action: 'REUSE_EXISTING',
          existingOrCreatedId: matchedDeal.id,
          searchCriteria: dealCriteria,
          validatedFieldNames: Object.keys(dealPayload),
        });
      } else {
        if (execute) {
          const created = await crm.createModuleRecord('Deals', dealPayload, {
            correlationId,
            idempotencyKey: `${profile.marker}:deal`,
          });
          dealId = created.data.id;
        }
        operations.push({
          step: 4,
          module: 'Deals',
          action: 'CREATE',
          existingOrCreatedId: dealId,
          searchCriteria: dealCriteria,
          validatedFieldNames: Object.keys(dealPayload),
          ...(!accountId || !contactId
            ? { notes: 'Will link Account_Name and Contact_Name to created demo IDs on --execute' }
            : {}),
        });
      }

      // 5. Associate CRM Product to Deal (verified via Deals/{id}/Products related list)
      let productAssociated = false;
      if (dealId && productId) {
        const relatedProducts = await crm.getDealRelatedProducts(
          dealId,
          ['id', 'Product_Name'],
          { correlationId }
        );
        productAssociated = relatedProducts.data.some((p) => p.id === productId);
      }

      if (productAssociated) {
        operations.push({
          step: 5,
          module: 'Deals/Products',
          action: 'ALREADY_ASSOCIATED',
          existingOrCreatedId: productId,
          searchCriteria: `Deals/${dealId}/Products contains ${productId}`,
          validatedFieldNames: ['id'],
        });
      } else {
        if (execute && dealId && productId && !supportsProductDetailsSubform) {
          await crm.associateDealProduct(dealId, productId, {
            correlationId,
            idempotencyKey: `${profile.marker}:deal-product`,
          });
          productAssociated = true;
        } else if (execute && dealId && productId && supportsProductDetailsSubform && !matchedDeal) {
          productAssociated = true;
        } else if (execute && dealId && productId && supportsProductDetailsSubform && matchedDeal) {
          await crm.associateDealProduct(dealId, productId, {
            correlationId,
            idempotencyKey: `${profile.marker}:deal-product`,
          });
          productAssociated = true;
        }
        operations.push({
          step: 5,
          module: 'Deals/Products',
          action: 'ASSOCIATE',
          existingOrCreatedId: productId,
          searchCriteria:
            dealId && productId
              ? `Deals/${dealId}/Products missing ${productId}`
              : supportsProductDetailsSubform
                ? `Include Product_Details line item (quantity=1, list_price=${profile.dealAmount}) on POST /crm/v7/Deals`
                : `Link Demo Product (Unit_Price=${profile.dealAmount}) to Demo Deal via PUT /crm/v7/Deals/{dealId}/Products`,
          validatedFieldNames: supportsProductDetailsSubform
            ? ['Product_Details']
            : ['id'],
        });
      }

      return {
        mode: execute ? 'EXECUTED' : 'DRY_RUN',
        marker: profile.marker,
        executedAt: new Date().toISOString(),
        correlationId,
        metadataVerifiedModules: modules,
        productAssociationStrategy,
        selectedIntegrationStatus,
        selectedProductCategory,
        records: {
          accountId,
          contactId,
          productId,
          dealId,
          productAssociated,
        },
        operations,
      };
    },
  };
}

export const demoSeeder = createDemoSeeder();
