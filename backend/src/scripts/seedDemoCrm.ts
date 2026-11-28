import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import { demoSeeder } from '../modules/demo/demoSeeder';

export interface SeedCliOptions {
  execute: boolean;
  dualInvoiceDemo?: boolean;
}

export function parseSeedCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): SeedCliOptions {
  const args = new Set(argv);
  const dualInvoiceDemo =
    args.has('--dual-invoice-demo') || envVars.npm_config_dual_invoice_demo === 'true';
  if (args.has('--dry-run')) {
    return {
      execute: false,
      ...(dualInvoiceDemo ? { dualInvoiceDemo: true } : {}),
    };
  }
  return {
    execute: args.has('--execute') || envVars.npm_config_execute === 'true',
    ...(dualInvoiceDemo ? { dualInvoiceDemo: true } : {}),
  };
}

async function main(): Promise<void> {
  const { execute, dualInvoiceDemo } = parseSeedCliArgs(process.argv.slice(2));

  try {
    const report = await demoSeeder.seedDemoRecords({
      execute,
      ...(dualInvoiceDemo ? { dualInvoiceDemo: true } : {}),
    });

    if (execute) {
      const targetFilename = dualInvoiceDemo
        ? 'docs/dual-invoice-demo-seed-result.json'
        : 'docs/demo-seed-result.json';
      const resultPath = process.cwd().endsWith('backend')
        ? path.resolve(process.cwd(), `../${targetFilename}`)
        : path.resolve(process.cwd(), targetFilename);
      await fs.mkdir(path.dirname(resultPath), { recursive: true });
      await fs.writeFile(resultPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    }

    console.log(JSON.stringify(report, null, 2));
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
