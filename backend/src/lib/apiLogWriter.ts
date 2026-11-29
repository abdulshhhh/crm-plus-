import type { OAuthProvider, Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { sanitizeApiLogEntry } from './redaction';

export interface ApiLogEntryInput {
  provider: OAuthProvider;
  dealId?: string;
  crmDealId?: string;
  correlationId: string;
  idempotencyKey?: string;
  method: string;
  endpoint: string;
  requestHeaders?: Record<string, unknown>;
  requestBody?: unknown;
  responseStatus?: number;
  responseBody?: unknown;
  durationMs: number;
  retryCount?: number;
  isSuccess: boolean;
  errorMessage?: string;
}

export interface ApiLogWriter {
  write(entry: ApiLogEntryInput): Promise<void>;
}

export const prismaApiLogWriter: ApiLogWriter = {
  async write(entry) {
    const sanitized = sanitizeApiLogEntry({
      requestHeaders: entry.requestHeaders,
      requestBody: entry.requestBody,
      responseBody: entry.responseBody,
      errorMessage: entry.errorMessage,
    });

    try {
      let resolvedDealId = entry.dealId;
      if (!resolvedDealId && entry.crmDealId) {
        const deal = await prisma.deal.findUnique({
          where: { crmDealId: entry.crmDealId },
          select: { id: true },
        });
        resolvedDealId = deal?.id;
      }

      await prisma.apiLog.create({
        data: {
          provider: entry.provider,
          dealId: resolvedDealId,
          crmDealId: entry.crmDealId,
          correlationId: entry.correlationId,
          idempotencyKey: entry.idempotencyKey,
          method: entry.method,
          endpoint: entry.endpoint,
          requestHeaders: sanitized.requestHeaders as Prisma.InputJsonValue | undefined,
          requestBody: sanitized.requestBody as Prisma.InputJsonValue | undefined,
          responseStatus: entry.responseStatus,
          responseBody: sanitized.responseBody as Prisma.InputJsonValue | undefined,
          durationMs: entry.durationMs,
          retryCount: entry.retryCount ?? 0,
          isSuccess: entry.isSuccess,
          errorMessage: sanitized.errorMessage,
        },
      });
    } catch {
      console.warn(`[api-log] Failed to persist ApiLog entry for correlationId=${entry.correlationId}`);
    }
  },
};

/**
 * Deletes ApiLog records older than retentionDays (preserving recent audit history).
 */
export async function pruneExpiredApiLogs(
  retentionDays: number,
  now: Date = new Date()
): Promise<number> {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
  const res = await prisma.apiLog.deleteMany({
    where: {
      createdAt: { lt: cutoff },
    },
  });
  return res.count;
}
