import { disconnectPrisma } from '../lib/prisma';
import { connectivityService } from '../modules/connectivity/connectivityService';

async function main(): Promise<void> {
  try {
    const report = await connectivityService.verifyZohoConnectivity();
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.overallSuccess ? 0 : 1;
  } finally {
    await disconnectPrisma();
  }
}

void main();
