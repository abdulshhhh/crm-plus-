import fs from 'node:fs/promises';
import path from 'node:path';
import { disconnectPrisma } from '../lib/prisma';
import {
  discoveryService,
  renderDiscoveryMarkdown,
} from '../modules/discovery/discoveryService';

async function main(): Promise<void> {
  try {
    const report = await discoveryService.runDiscovery();
    const markdown = renderDiscoveryMarkdown(report);
    const outputPath = path.resolve(process.cwd(), '../docs/zoho-discovery.md');
    const fallbackRootPath = path.resolve(process.cwd(), 'docs/zoho-discovery.md');
    const resolvedPath = process.cwd().endsWith('backend') ? outputPath : fallbackRootPath;

    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.writeFile(resolvedPath, markdown, 'utf8');

    console.log(
      JSON.stringify(
        {
          status: 'ok',
          outputPath: resolvedPath,
          generatedAt: report.generatedAt,
          correlationId: report.correlationId,
          organizationId: report.organizationId,
          crmFieldCounts: {
            Deals: report.crmMetadata.Deals.length,
            Accounts: report.crmMetadata.Accounts.length,
            Contacts: report.crmMetadata.Contacts.length,
            Products: report.crmMetadata.Products.length,
          },
          customFieldCounts: {
            Deals: report.crmMetadata.Deals.filter((f) => f.customField).length,
            Accounts: report.crmMetadata.Accounts.filter((f) => f.customField).length,
            Contacts: report.crmMetadata.Contacts.filter((f) => f.customField).length,
            Products: report.crmMetadata.Products.filter((f) => f.customField).length,
          },
          dealCounts: report.dealCounts,
          samples: {
            deals: report.dealsSample.length,
            accounts: report.accountsSample.length,
            contacts: report.contactsSample.length,
            products: report.productsSample.length,
            booksContacts: report.booksContacts.length,
            booksItems: report.booksItems.length,
          },
          customerMatchCandidates: report.customerMatchCandidates.length,
          productMatchCandidates: report.productMatchCandidates.length,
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
