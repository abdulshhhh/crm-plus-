import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { customerSyncService } from '../modules/customers/customerSyncService';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';

export function parseCustomerSyncCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { dryRun: boolean; accountId?: string; contactId?: string } {
  const args = new Set(argv);
  const accountId = readCliFlagValue(argv, '--account-id');
  const contactId = readCliFlagValue(argv, '--contact-id');
  if (contactId && !accountId) {
    throw new Error('--contact-id requires --account-id');
  }
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');
  return {
    dryRun,
    ...(accountId ? { accountId } : {}),
    ...(contactId ? { contactId } : {}),
  };
}

async function main(): Promise<void> {
  const { dryRun, accountId, contactId } = parseCustomerSyncCliArgs(process.argv.slice(2));

  try {
    const result = await customerSyncService.syncCustomer({
      crmAccountId: accountId ?? KNOWN_DEMO_CRM_IDS.accountId,
      crmContactId: accountId ? contactId ?? undefined : KNOWN_DEMO_CRM_IDS.contactId,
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
