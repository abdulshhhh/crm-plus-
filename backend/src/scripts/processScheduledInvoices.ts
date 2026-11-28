import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { milestoneInvoiceService } from '../modules/invoices/milestoneInvoiceService';

export function parseScheduledInvoicesCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean; crmDealId?: string } {
  const args = new Set(argv);
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');
  const crmDealId = readCliFlagValue(argv, '--deal-id');
  return {
    dryRun,
    ...(crmDealId ? { crmDealId } : {}),
  };
}

async function main(): Promise<void> {
  const { dryRun, crmDealId } = parseScheduledInvoicesCliArgs(process.argv.slice(2));

  try {
    const summary = await milestoneInvoiceService.processDueScheduledInvoices({
      dryRun,
      ...(crmDealId ? { crmDealId } : {}),
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
