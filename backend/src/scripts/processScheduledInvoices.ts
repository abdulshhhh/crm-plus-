import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { milestoneInvoiceService } from '../modules/invoices/milestoneInvoiceService';

export function parseScheduledInvoicesCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean; crmDealId?: string; allDueDeals?: boolean } {
  const args = new Set(argv);
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');
  const crmDealId = readCliFlagValue(argv, '--deal-id');
  const allDueDeals = args.has('--all-due-deals');
  return {
    dryRun,
    ...(crmDealId ? { crmDealId } : {}),
    ...(allDueDeals ? { allDueDeals: true } : {}),
  };
}

export async function runScheduledInvoicesCli(options: {
  dryRun: boolean;
  crmDealId?: string;
  allDueDeals?: boolean;
  service?: Pick<typeof milestoneInvoiceService, 'processDueScheduledInvoices'>;
  disconnect?: () => Promise<void>;
}) {
  if (!options.dryRun && !options.crmDealId && !options.allDueDeals) {
    throw new Error(
      'Safety block: live scheduled invoice execution requires --deal-id=<crmDealId> (or explicit --all-due-deals).'
    );
  }
  const service = options.service ?? milestoneInvoiceService;
  const disconnect = options.disconnect ?? disconnectPrisma;
  try {
    return await service.processDueScheduledInvoices({
      dryRun: options.dryRun,
      ...(options.crmDealId ? { crmDealId: options.crmDealId } : {}),
    });
  } finally {
    await disconnect();
  }
}

async function main(): Promise<void> {
  const { dryRun, crmDealId, allDueDeals } = parseScheduledInvoicesCliArgs(process.argv.slice(2));
  const summary = await runScheduledInvoicesCli({ dryRun, crmDealId, allDueDeals });
  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  void main();
}
