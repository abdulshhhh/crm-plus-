import fs from 'node:fs/promises';
import path from 'node:path';
import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { demoDatasetV2Workflow } from '../modules/demo/demoDatasetV2Workflow';
import { parseTaxModeInput, type TaxModeValue } from '../modules/finance/financialCalculator';

export interface SyncDatasetV2CliOptions {
  execute: boolean;
  auditAll?: boolean;
  syncMappings: boolean;
  syncCustomers: boolean;
  dealKey?: string;
  crmDealId?: string;
  issueSigning: boolean;
  processDueForDeal: boolean;
  taxMode: TaxModeValue;
  reportOut?: string;
}

export function parseSyncDatasetV2CliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): SyncDatasetV2CliOptions {
  const args = new Set(argv);
  const auditAll = args.has('--audit-all');
  const requestedExecute = args.has('--execute') || envVars.npm_config_execute === 'true';

  if (auditAll && requestedExecute && !args.has('--dry-run')) {
    throw new Error('--audit-all is strictly read-only and cannot be combined with --execute.');
  }

  const execute = auditAll || args.has('--dry-run') ? false : requestedExecute;

  const syncMappings = args.has('--sync-mappings');
  const syncCustomers = args.has('--sync-customers');
  const dealKey = readCliFlagValue(argv, '--deal-key');
  const crmDealId = readCliFlagValue(argv, '--deal-id');
  const issueSigning = args.has('--issue-signing');
  const processDueForDeal = args.has('--process-due');
  const rawTax = readCliFlagValue(argv, '--tax-mode') ?? envVars.DEMO_TAX_MODE ?? 'DEMO_SIMULATED_VAT';
  const reportOut = readCliFlagValue(argv, '--report-out');

  if (!auditAll && !syncMappings && !syncCustomers && !dealKey && !crmDealId) {
    throw new Error(
      'Specify an explicit action: --audit-all --dry-run, --sync-mappings, --sync-customers, or per-deal --deal-key=<key> / --deal-id=<id>.'
    );
  }
  if ((issueSigning || processDueForDeal) && !dealKey && !crmDealId) {
    throw new Error(
      '--issue-signing and --process-due require explicit --deal-key=<key> or --deal-id=<id>.'
    );
  }

  return {
    execute,
    ...(auditAll ? { auditAll: true } : {}),
    syncMappings,
    syncCustomers,
    ...(dealKey ? { dealKey } : {}),
    ...(crmDealId ? { crmDealId } : {}),
    issueSigning,
    processDueForDeal,
    taxMode: parseTaxModeInput(rawTax),
    ...(reportOut ? { reportOut } : {}),
  };
}

async function main(): Promise<void> {
  const opts = parseSyncDatasetV2CliArgs(process.argv.slice(2));

  try {
    let payload: unknown;
    if (opts.auditAll && !opts.syncMappings && !opts.syncCustomers && !opts.dealKey && !opts.crmDealId) {
      payload = await demoDatasetV2Workflow.auditAllScenarios({
        taxMode: opts.taxMode,
      });
    } else {
      const output: Record<string, unknown> = {
        mode: opts.execute ? 'EXECUTED' : 'DRY_RUN',
      };
      if (opts.auditAll) {
        output.audit = await demoDatasetV2Workflow.auditAllScenarios({
          taxMode: opts.taxMode,
        });
      }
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
      payload = output;
    }

    const json = JSON.stringify(payload, null, 2);
    if (opts.reportOut) {
      const target = path.resolve(process.cwd(), opts.reportOut);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, `${json}\n`, 'utf8');
    }
    console.log(json);
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
