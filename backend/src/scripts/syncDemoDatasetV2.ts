import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { demoDatasetV2Workflow } from '../modules/demo/demoDatasetV2Workflow';
import { parseTaxModeInput, type TaxModeValue } from '../modules/finance/financialCalculator';

export interface SyncDatasetV2CliOptions {
  execute: boolean;
  syncMappings: boolean;
  syncCustomers: boolean;
  dealKey?: string;
  crmDealId?: string;
  issueSigning: boolean;
  processDueForDeal: boolean;
  taxMode: TaxModeValue;
}

export function parseSyncDatasetV2CliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): SyncDatasetV2CliOptions {
  const args = new Set(argv);
  const execute = args.has('--dry-run')
    ? false
    : args.has('--execute') || envVars.npm_config_execute === 'true';

  const syncMappings = args.has('--sync-mappings');
  const syncCustomers = args.has('--sync-customers');
  const dealKey = readCliFlagValue(argv, '--deal-key');
  const crmDealId = readCliFlagValue(argv, '--deal-id');
  const issueSigning = args.has('--issue-signing');
  const processDueForDeal = args.has('--process-due');
  const rawTax = readCliFlagValue(argv, '--tax-mode') ?? envVars.DEMO_TAX_MODE ?? 'DEMO_SIMULATED_VAT';

  if (!syncMappings && !syncCustomers && !dealKey && !crmDealId) {
    throw new Error(
      'Specify an explicit action: --sync-mappings, --sync-customers, or per-deal --deal-key=<key> / --deal-id=<id>.'
    );
  }
  if ((issueSigning || processDueForDeal) && !dealKey && !crmDealId) {
    throw new Error(
      '--issue-signing and --process-due require explicit --deal-key=<key> or --deal-id=<id>.'
    );
  }

  return {
    execute,
    syncMappings,
    syncCustomers,
    ...(dealKey ? { dealKey } : {}),
    ...(crmDealId ? { crmDealId } : {}),
    issueSigning,
    processDueForDeal,
    taxMode: parseTaxModeInput(rawTax),
  };
}

async function main(): Promise<void> {
  const opts = parseSyncDatasetV2CliArgs(process.argv.slice(2));
  const output: Record<string, unknown> = {
    mode: opts.execute ? 'EXECUTED' : 'DRY_RUN',
  };

  try {
    if (opts.syncMappings) {
      output.mappings = await demoDatasetV2Workflow.syncProductMappings({
        execute: opts.execute,
      });
    }
    if (opts.syncCustomers) {
      output.customers = await demoDatasetV2Workflow.syncAllEligibleCustomers({
        execute: opts.execute,
      });
    }
    if (opts.dealKey || opts.crmDealId) {
      output.dealWorkflow = await demoDatasetV2Workflow.runPerDeal({
        dealKey: opts.dealKey,
        crmDealId: opts.crmDealId,
        execute: opts.execute,
        taxMode: opts.taxMode,
        issueSigning: opts.issueSigning,
        processDueForDeal: opts.processDueForDeal,
      });
    }

    console.log(JSON.stringify(output, null, 2));
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
