import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import {
  demoCrmVerificationService,
  KNOWN_DEMO_CRM_IDS,
  renderDemoCrmVerificationMarkdown,
} from '../modules/demo/demoCrmVerificationService';

async function main(): Promise<void> {
  try {
    const report = await demoCrmVerificationService.verifyDemoRecords(KNOWN_DEMO_CRM_IDS);
    const markdown = renderDemoCrmVerificationMarkdown(report);
    const outputPath = process.cwd().endsWith('backend')
      ? path.resolve(process.cwd(), '../docs/demo-crm-verification.md')
      : path.resolve(process.cwd(), 'docs/demo-crm-verification.md');

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, markdown, 'utf8');

    console.log(
      JSON.stringify(
        {
          status: report.overallPassed ? 'PASS' : 'DISCREPANCIES_FOUND',
          outputPath,
          verifiedAt: report.verifiedAt,
          correlationId: report.correlationId,
          checks: report.checks.map((c) => ({
            id: c.id,
            passed: c.passed,
            actual: c.actual,
          })),
          discrepancies: report.discrepancies,
        },
        null,
        2
      )
    );
  } finally {
    await disconnectPrisma();
  }
}

if (require.main === module) {
  void main();
}
