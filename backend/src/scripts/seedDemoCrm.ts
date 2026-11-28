import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import { demoSeeder } from '../modules/demo/demoSeeder';

export interface SeedCliOptions {
  execute: boolean;
}

export function parseSeedCliArgs(
  argv: string[],
  envVars: NodeJS.ProcessEnv = process.env
): SeedCliOptions {
  const args = new Set(argv);
  if (args.has('--dry-run')) {
    return { execute: false };
  }
  return {
    execute: args.has('--execute') || envVars.npm_config_execute === 'true',
  };
}

async function main(): Promise<void> {
  const { execute } = parseSeedCliArgs(process.argv.slice(2));

  try {
    const report = await demoSeeder.seedDemoRecords({ execute });

    if (execute) {
      const resultPath = process.cwd().endsWith('backend')
        ? path.resolve(process.cwd(), '../docs/demo-seed-result.json')
        : path.resolve(process.cwd(), 'docs/demo-seed-result.json');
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
