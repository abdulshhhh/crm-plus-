import { disconnectPrisma } from '../lib/prisma';
import { KNOWN_DEMO_CRM_IDS } from '../modules/demo/demoCrmVerificationService';
import { paymentSyncService } from '../modules/payments/paymentSyncService';

export const KNOWN_DEMO_SIGNING_INVOICE_ID = '12406000000006180';
export const DEFAULT_DEMO_PAYMENT_AMOUNT = '20000.00';

export function parseDemoPaymentCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): {
  dryRun: boolean;
  crmDealId: string;
  zohoInvoiceId: string;
  amount: string;
  paymentSequence: number;
} {
  const args = new Set(argv);
  const dryRun = args.has('--dry-run')
    ? true
    : !(args.has('--execute') || envVars.npm_config_execute === 'true');

  const getFlag = (prefix: string) => {
    const match = argv.find((a) => a.startsWith(prefix));
    return match ? match.slice(prefix.length) : undefined;
  };

  return {
    dryRun,
    crmDealId: getFlag('--deal-id=') ?? KNOWN_DEMO_CRM_IDS.dealId,
    zohoInvoiceId: getFlag('--invoice-id=') ?? KNOWN_DEMO_SIGNING_INVOICE_ID,
    amount: getFlag('--amount=') ?? DEFAULT_DEMO_PAYMENT_AMOUNT,
    paymentSequence: Number(getFlag('--seq=') ?? '1'),
  };
}

async function main(): Promise<void> {
  const opts = parseDemoPaymentCliArgs(process.argv.slice(2));

  try {
    const result = await paymentSyncService.recordInvoicePayment({
      crmDealId: opts.crmDealId,
      zohoInvoiceId: opts.zohoInvoiceId,
      amount: opts.amount,
      paymentSequence: opts.paymentSequence,
      dryRun: opts.dryRun,
    });
    console.log(JSON.stringify(result, null, 2));

    if (
      result.outcome === 'SYNC_FAILED' ||
      result.outcome === 'UNKNOWN_PENDING_RECONCILIATION' ||
      result.outcome === 'BLOCKED_PRECONDITION' ||
      result.outcome === 'BLOCKED_OVER_ALLOCATION'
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
