import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import { createDemoDatasetV2Seeder } from '../modules/demo/demoDatasetV2';

export function parseDemoDatasetV2CliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): {
  execute: boolean;
  offline: boolean;
  reportOut?: string;
} {
  const args = new Set(argv);
  const execute = args.has('--dry-run')
    ? false
    : args.has('--execute') || envVars.npm_config_execute === 'true';
  const offline = args.has('--offline') || envVars.npm_config_offline === 'true';

  let reportOut: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--report-out' && argv[i + 1]) {
      reportOut = argv[i + 1];
    }
  }

  return { execute, offline, ...(reportOut ? { reportOut } : {}) };
}

async function main(): Promise<void> {
  const { execute, offline, reportOut } = parseDemoDatasetV2CliArgs(process.argv.slice(2));
  const seeder = createDemoDatasetV2Seeder();

  try {
    const report = await seeder.generateReport({ execute, offline });
    const json = JSON.stringify(report, null, 2);

    if (reportOut) {
      const target = path.resolve(process.cwd(), reportOut);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, `${json}\n`, 'utf8');
    }

    console.log(json);
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
