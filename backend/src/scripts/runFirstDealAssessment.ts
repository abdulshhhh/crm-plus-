import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import {
  firstDealAssessmentService,
  renderFirstDealAssessmentMarkdown,
} from '../modules/discovery/firstDealAssessmentService';

async function main(): Promise<void> {
  try {
    const report = await firstDealAssessmentService.assessFirstDeal();
    const markdown = renderFirstDealAssessmentMarkdown(report);
    const outputPath = process.cwd().endsWith('backend')
      ? path.resolve(process.cwd(), '../docs/first-deal-assessment.md')
      : path.resolve(process.cwd(), 'docs/first-deal-assessment.md');

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, markdown, 'utf8');

    console.log(
      JSON.stringify(
        {
          status: 'ok',
          outputPath,
          generatedAt: report.generatedAt,
          correlationId: report.correlationId,
          closedWonDealsCount: report.closedWonDeals.length,
          recommendedDealId: report.recommendedCandidate?.dealId ?? null,
          recommendedDealName: report.recommendedCandidate?.dealName ?? null,
          recommendedScore: report.recommendedCandidate?.qualificationScore ?? null,
          booksItemSuitable: report.booksItemSuitability.suitable,
          strategy: report.useExistingDealOrCreateDemo,
        },
        null,
        2
      )
    );
  } finally {
    await disconnectPrisma();
  }
}

void main();
