import { disconnectPrisma } from '../lib/prisma';
import {
  goLiveOutboxRecoveryRunner,
  type GoLiveRecoveryReport,
} from '../modules/reconciliation/recoverGoLiveOutboxJob';

export function parseRecoverGoLiveCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): { execute: boolean } {
  const args = new Set(argv);
  if (args.has('--dry-run')) {
    return { execute: false };
  }
  return {
    execute: args.has('--execute') || envVars.npm_config_execute === 'true',
  };
}

export async function runRecoverGoLiveCli(options: {
  execute: boolean;
  runner?: Pick<typeof goLiveOutboxRecoveryRunner, 'run'>;
  disconnect?: () => Promise<void>;
  logStdout?: (line: string) => void;
}): Promise<GoLiveRecoveryReport> {
  const runner = options.runner ?? goLiveOutboxRecoveryRunner;
  const disconnect = options.disconnect ?? disconnectPrisma;
  const logStdout = options.logStdout ?? console.log;

  try {
    const report = await runner.run({ execute: options.execute });
    logStdout(JSON.stringify(report, null, 2));
    return report;
  } finally {
    await disconnect();
  }
}

async function main(): Promise<void> {
  const { execute } = parseRecoverGoLiveCliArgs(process.argv.slice(2));
  const report = await runRecoverGoLiveCli({ execute });
  if (report.outcome.startsWith('ABORTED_')) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  void main();
}
