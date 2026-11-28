import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readCliFlagValue } from '../lib/cliArgs';
import { disconnectPrisma } from '../lib/prisma';
import { demoSeeder, type DemoSeedReport } from '../modules/demo/demoSeeder';

export interface SeedCliOptions {
  execute: boolean;
  dualInvoiceDemo?: boolean;
  outputPath?: string;
}

export interface SeedResultFs {
  mkdir(dirPath: string, options: { recursive: true }): Promise<unknown>;
  writeFile(filePath: string, data: string, encoding: BufferEncoding): Promise<void>;
}

export function parseSeedCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): SeedCliOptions {
  const args = new Set(argv);
  const dualInvoiceDemo =
    args.has('--dual-invoice-demo') || envVars.npm_config_dual_invoice_demo === 'true';
  const outputPath = readCliFlagValue(argv, '--output');
  const execute = args.has('--dry-run')
    ? false
    : args.has('--execute') || envVars.npm_config_execute === 'true';

  return {
    execute,
    ...(dualInvoiceDemo ? { dualInvoiceDemo: true } : {}),
    ...(outputPath ? { outputPath } : {}),
  };
}

export function resolveSeedResultPath(
  options: { dualInvoiceDemo?: boolean; outputPath?: string },
  envVars: NodeJS.ProcessEnv = process.env,
  tmpDir: string = os.tmpdir()
): string {
  const configured = options.outputPath?.trim() || envVars.SEED_RESULT_PATH?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  const targetFilename = options.dualInvoiceDemo
    ? 'dual-invoice-demo-seed-result.json'
    : 'demo-seed-result.json';
  return path.join(tmpDir, targetFilename);
}

export async function runSeedDemoCrm(
  options: SeedCliOptions & {
    seeder?: Pick<typeof demoSeeder, 'seedDemoRecords'>;
    fsImpl?: SeedResultFs;
    envVars?: NodeJS.ProcessEnv;
    logStdout?: (line: string) => void;
    logStderr?: (line: string) => void;
    disconnect?: () => Promise<void>;
  }
): Promise<DemoSeedReport> {
  const seeder = options.seeder ?? demoSeeder;
  const fsImpl = options.fsImpl ?? fs;
  const envVars = options.envVars ?? process.env;
  const logStdout = options.logStdout ?? console.log;
  const logStderr = options.logStderr ?? console.error;
  const disconnect = options.disconnect ?? disconnectPrisma;

  try {
    const report = await seeder.seedDemoRecords({
      execute: options.execute,
      ...(options.dualInvoiceDemo ? { dualInvoiceDemo: true } : {}),
    });

    // Always print complete seed result (including generated CRM IDs) before any optional file write
    logStdout(JSON.stringify(report, null, 2));

    if (options.execute) {
      const resultPath = resolveSeedResultPath(
        { dualInvoiceDemo: options.dualInvoiceDemo, outputPath: options.outputPath },
        envVars
      );
      try {
        await fsImpl.mkdir(path.dirname(resultPath), { recursive: true });
        await fsImpl.writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logStderr(
          `Warning: failed to write optional seed result file "${resultPath}": ${message}. Created CRM IDs were printed to stdout.`
        );
      }
    }

    return report;
  } finally {
    await disconnect();
  }
}

async function main(): Promise<void> {
  const cliOptions = parseSeedCliArgs(process.argv.slice(2));
  await runSeedDemoCrm(cliOptions);
}

if (require.main === module) {
  void main();
}
