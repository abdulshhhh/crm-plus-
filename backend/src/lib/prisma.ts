import { PrismaClient } from '@prisma/client';
import { env } from '../config/env';

declare global {
  // eslint-disable-next-line no-var
  var __prismaClient: PrismaClient | undefined;
}

/**
 * Shared Prisma client instance for the modular monolith.
 * Reused across hot reloads in development.
 */
export const prisma =
  globalThis.__prismaClient ??
  new PrismaClient({
    log: env.isProduction ? ['error', 'warn'] : ['warn', 'error'],
  });

if (!env.isProduction) {
  globalThis.__prismaClient = prisma;
}

export async function disconnectPrisma(): Promise<void> {
  await prisma.$disconnect();
}
