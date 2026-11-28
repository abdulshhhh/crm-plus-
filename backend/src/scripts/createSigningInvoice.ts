import { disconnectPrisma } from '../lib/prisma';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';
import { milestoneInvoiceService } from '../modules/invoices/milestoneInvoiceService';

export function parseSigningInvoiceCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean; crmDealId: string } {
  const args = new Set(argv);
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');

  const dealArg = argv.find((a) => a.startsWith('--deal-id='));
  const crmDealId = dealArg ? dealArg.slice('--deal-id='.length) : KNOWN_DEMO_CRM_IDS.dealId;

  return { dryRun, crmDealId };
}

async function main(): Promise<void> {
  const { dryRun, crmDealId } = parseSigningInvoiceCliArgs(process.argv.slice(2));

  try {
    const result = await milestoneInvoiceService.issueMilestoneInvoice({
      crmDealId,
      milestoneType: 'SIGNING',
      dryRun,
    });
    console.log(JSON.stringify(result, null, 2));

    if (
      result.outcome === 'SYNC_FAILED' ||
      result.outcome === 'UNKNOWN_PENDING_RECONCILIATION' ||
      result.outcome === 'BLOCKED_TAX_CONFIG' ||
      result.outcome === 'BLOCKED_PRECONDITION' ||
      result.outcome === 'BLOCKED_NOT_DUE'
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
