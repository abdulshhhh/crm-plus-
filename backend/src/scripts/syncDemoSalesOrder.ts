import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';
import {
  parseTaxModeInput,
  type TaxModeValue,
} from '../modules/finance/financialCalculator';
import { salesOrderSyncService } from '../modules/salesOrders/salesOrderSyncService';

export function parseSalesOrderSyncCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean; reconcileOnly: boolean; taxMode: TaxModeValue; crmDealId?: string } {
  const args = new Set(argv);
  const reconcileOnly = args.has('--reconcile-only');
  if (reconcileOnly && args.has('--dry-run')) {
    throw new Error('--reconcile-only cannot be combined with --dry-run');
  }
  const dryRun = reconcileOnly ? false : args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');

  const flagArg = argv.find((a) => a.startsWith('--tax-mode='));
  const rawMode = flagArg ? flagArg.slice('--tax-mode='.length) : envVars.DEMO_TAX_MODE;
  const crmDealId = readCliFlagValue(argv, '--deal-id');

  return {
    dryRun,
    reconcileOnly,
    taxMode: parseTaxModeInput(rawMode),
    ...(crmDealId ? { crmDealId } : {}),
  };
}

async function main(): Promise<void> {
  const { dryRun, reconcileOnly, taxMode, crmDealId } = parseSalesOrderSyncCliArgs(
    process.argv.slice(2)
  );

  try {
    const result = await salesOrderSyncService.syncSalesOrder({
      crmDealId: crmDealId ?? KNOWN_DEMO_CRM_IDS.dealId,
      vatRate: '5.00',
      taxMode,
      dryRun,
      reconcileOnly,
    });
    console.log(JSON.stringify(result, null, 2));

    if (
      result.outcome === 'SYNC_FAILED' ||
      result.outcome === 'UNKNOWN_PENDING_RECONCILIATION' ||
      result.outcome === 'BLOCKED_TAX_CONFIG' ||
      result.outcome === 'BLOCKED_TAX_MODE_MISMATCH' ||
      result.outcome === 'BLOCKED_PRODUCT_MAPPING' ||
      result.outcome === 'BLOCKED_PRECONDITION'
    ) {
      process.exitCode = 1;
    }
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
