import { disconnectPrisma } from '../lib/prisma';
import { customerSyncService } from '../modules/customers/customerSyncService';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';

export function parseCustomerSyncCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean } {
  const args = new Set(argv);
  if (args.has('--dry-run')) {
    return { dryRun: true };
  }
  const execute = args.has('--execute') || envVars.npm_config_execute === 'true';
  return { dryRun: !execute };
}

async function main(): Promise<void> {
  const { dryRun } = parseCustomerSyncCliArgs(process.argv.slice(2));

  try {
    const result = await customerSyncService.syncCustomer({
      crmAccountId: KNOWN_DEMO_CRM_IDS.accountId,
      crmContactId: KNOWN_DEMO_CRM_IDS.contactId,
      currency: 'AED',
      dryRun,
    });
    console.log(JSON.stringify(result, null, 2));
    if (
      result.outcome === 'SYNC_FAILED' ||
      result.outcome === 'UNKNOWN_PENDING_RECONCILIATION'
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
