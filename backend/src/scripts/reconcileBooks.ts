import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { booksReverseSyncService } from '../modules/reconciliation/reverseSyncService';

export function parseReconcileBooksCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): {
  dryRun: boolean;
  crmDealId?: string;
} {
  const args = new Set(argv);
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');

  const crmDealId = readCliFlagValue(argv, '--deal');

  return { dryRun, ...(crmDealId ? { crmDealId } : {}) };
}

async function main(): Promise<void> {
  const { dryRun, crmDealId } = parseReconcileBooksCliArgs(process.argv.slice(2));

  try {
    const result = await booksReverseSyncService.runScheduledReconciliation({
      dryRun,
      crmDealId,
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
