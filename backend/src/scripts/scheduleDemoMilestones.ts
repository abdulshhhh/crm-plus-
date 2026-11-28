import { disconnectPrisma } from '../lib/prisma';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';
import {
  milestoneInvoiceService,
  type ScheduleMilestonesResult,
} from '../modules/invoices/milestoneInvoiceService';

export function parseScheduleMilestonesCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { execute: boolean; crmDealId: string } {
  const args = new Set(argv);
  const execute = args.has('--execute') || envVars.npm_config_execute === 'true';

  const dealArg = argv.find((a) => a.startsWith('--deal-id='));
  const rawDealId = dealArg ? dealArg.slice('--deal-id='.length) : KNOWN_DEMO_CRM_IDS.dealId;

  return {
    execute,
    crmDealId: rawDealId.trim(),
  };
}

export async function runScheduleDemoMilestones(options: {
  execute: boolean;
  crmDealId: string;
  service?: Pick<typeof milestoneInvoiceService, 'scheduleMilestonesOnly'>;
  disconnect?: () => Promise<void>;
}): Promise<
  | ScheduleMilestonesResult
  | {
      executed: false;
      crmDealId: string;
      message: string;
    }
> {
  if (!options.execute) {
    return {
      executed: false,
      crmDealId: options.crmDealId,
      message:
        'Dry guard active. Pass --execute to persist schedule-only milestones and future outbox jobs without creating invoices.',
    };
  }

  const service = options.service ?? milestoneInvoiceService;
  const disconnect = options.disconnect ?? disconnectPrisma;

  try {
    return await service.scheduleMilestonesOnly({
      crmDealId: options.crmDealId,
    });
  } finally {
    await disconnect();
  }
}

async function main(): Promise<void> {
  const { execute, crmDealId } = parseScheduleMilestonesCliArgs(process.argv.slice(2));
  const result = await runScheduleDemoMilestones({ execute, crmDealId });
  console.log(JSON.stringify(result, null, 2));

  if ('outcome' in result && result.outcome !== 'SCHEDULED') {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void main();
}
