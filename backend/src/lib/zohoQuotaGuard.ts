import { OAuthProvider, OutboxEventStatus, Prisma } from '@prisma/client';
import { prisma } from './prisma';

export interface QuotaCircuitState {
  provider: OAuthProvider;
  isPaused: boolean;
  reason: string | null;
  pausedAt: string | null;
  resetAt: string | null;
  consecutiveRateLimits: number;
}

export interface QuotaGuardStore {
  getState(provider: OAuthProvider): Promise<QuotaCircuitState | null>;
  saveState(state: QuotaCircuitState): Promise<void>;
}

const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 3_600_000; // 1 hour conservative pause on explicit daily quota exhaustion

function quotaSystemKey(provider: OAuthProvider): string {
  return `system:quota-circuit:${provider}`;
}

export const prismaQuotaGuardStore: QuotaGuardStore = {
  async getState(provider) {
    try {
      const row = await prisma.outboxEvent.findUnique({
        where: { idempotencyKey: quotaSystemKey(provider) },
      });
      if (!row || !row.payload || typeof row.payload !== 'object' || Array.isArray(row.payload)) {
        return null;
      }
      const p = row.payload as Record<string, unknown>;
      return {
        provider,
        isPaused: Boolean(p.isPaused),
        reason: typeof p.reason === 'string' ? p.reason : null,
        pausedAt: typeof p.pausedAt === 'string' ? p.pausedAt : null,
        resetAt: typeof p.resetAt === 'string' ? p.resetAt : null,
        consecutiveRateLimits:
          typeof p.consecutiveRateLimits === 'number' ? p.consecutiveRateLimits : 0,
      };
    } catch {
      return null;
    }
  },

  async saveState(state) {
    try {
      await prisma.outboxEvent.upsert({
        where: { idempotencyKey: quotaSystemKey(state.provider) },
        create: {
          aggregateType: 'QuotaCircuit',
          aggregateId: state.provider,
          eventType: 'ZOHO_API_QUOTA_STATE',
          idempotencyKey: quotaSystemKey(state.provider),
          payload: state as unknown as Prisma.InputJsonValue,
          status: state.isPaused ? OutboxEventStatus.PENDING : OutboxEventStatus.COMPLETED,
          nextRetryAt: state.resetAt ? new Date(state.resetAt) : null,
          lastError: state.reason,
        },
        update: {
          payload: state as unknown as Prisma.InputJsonValue,
          status: state.isPaused ? OutboxEventStatus.PENDING : OutboxEventStatus.COMPLETED,
          nextRetryAt: state.resetAt ? new Date(state.resetAt) : null,
          lastError: state.reason,
        },
      });
    } catch {
      // Fall back safely to in-memory state if DB unavailable (e.g., isolated unit tests)
    }
  },
};

export function parseQuotaResetDelayMs(params: {
  retryAfterHeader?: string | null;
  errorMessage?: string | null;
  defaultCooldownMs?: number;
}): { delayMs: number; isDailyLimit: boolean } {
  const msg = params.errorMessage ?? '';
  const isDailyLimit = /\b(daily|day|24.?hour|quota exhausted|limit exceeded|maximum limit)\b/i.test(
    msg
  );

  if (params.retryAfterHeader) {
    const numericSec = Number(params.retryAfterHeader);
    if (Number.isFinite(numericSec) && numericSec > 0) {
      return {
        delayMs: Math.min(numericSec * 1000, DEFAULT_DAILY_QUOTA_COOLDOWN_MS),
        isDailyLimit,
      };
    }
    const parsedDate = Date.parse(params.retryAfterHeader);
    if (!Number.isNaN(parsedDate)) {
      const diff = parsedDate - Date.now();
      if (diff > 0) {
        return {
          delayMs: Math.min(diff, DEFAULT_DAILY_QUOTA_COOLDOWN_MS),
          isDailyLimit,
        };
      }
    }
  }

  return {
    delayMs: isDailyLimit
      ? params.defaultCooldownMs ?? DEFAULT_DAILY_QUOTA_COOLDOWN_MS
      : params.defaultCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    isDailyLimit,
  };
}

export function createZohoQuotaGuard(deps: {
  store?: QuotaGuardStore;
  now?: () => Date;
  defaultCooldownMs?: number;
  persistToStore?: boolean;
} = {}) {
  const store = deps.store ?? prismaQuotaGuardStore;
  const now = deps.now ?? (() => new Date());
  const defaultCooldownMs = deps.defaultCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const persistToStore = deps.persistToStore ?? true;
  const memoryCache = new Map<OAuthProvider, QuotaCircuitState>();

  async function getStatus(provider: OAuthProvider): Promise<QuotaCircuitState> {
    let current = memoryCache.get(provider) ?? null;
    if (!current && persistToStore) {
      current = await store.getState(provider);
      if (current) memoryCache.set(provider, current);
    }

    if (!current) {
      return {
        provider,
        isPaused: false,
        reason: null,
        pausedAt: null,
        resetAt: null,
        consecutiveRateLimits: 0,
      };
    }

    if (current.isPaused && current.resetAt) {
      const resetMs = new Date(current.resetAt).getTime();
      if (!Number.isNaN(resetMs) && now().getTime() >= resetMs) {
        const cleared: QuotaCircuitState = {
          provider,
          isPaused: false,
          reason: null,
          pausedAt: null,
          resetAt: null,
          consecutiveRateLimits: 0,
        };
        memoryCache.set(provider, cleared);
        if (persistToStore) {
          await store.saveState(cleared);
        }
        return cleared;
      }
    }

    return current;
  }

  async function recordRateLimit(params: {
    provider: OAuthProvider;
    retryAfterHeader?: string | null;
    errorMessage?: string | null;
  }): Promise<QuotaCircuitState> {
    const prev = await getStatus(params.provider);
    const { delayMs, isDailyLimit } = parseQuotaResetDelayMs({
      retryAfterHeader: params.retryAfterHeader,
      errorMessage: params.errorMessage,
      defaultCooldownMs: isDailyLimitHint(params.errorMessage)
        ? Math.max(defaultCooldownMs, DEFAULT_DAILY_QUOTA_COOLDOWN_MS)
        : defaultCooldownMs,
    });

    const currentNow = now();
    const nextState: QuotaCircuitState = {
      provider: params.provider,
      isPaused: true,
      reason: isDailyLimit
        ? `Zoho ${params.provider} daily API quota exhausted; paused until ${new Date(currentNow.getTime() + delayMs).toISOString()}`
        : `Zoho ${params.provider} rate-limited (HTTP 429); cooling down for ${Math.round(delayMs / 1000)}s`,
      pausedAt: currentNow.toISOString(),
      resetAt: new Date(currentNow.getTime() + delayMs).toISOString(),
      consecutiveRateLimits: prev.consecutiveRateLimits + 1,
    };

    memoryCache.set(params.provider, nextState);
    if (persistToStore) {
      await store.saveState(nextState);
    }
    return nextState;
  }

  async function recordSuccess(provider: OAuthProvider): Promise<void> {
    const current = memoryCache.get(provider);
    if (!current || (!current.isPaused && current.consecutiveRateLimits === 0)) {
      return;
    }
    const reset: QuotaCircuitState = {
      provider,
      isPaused: false,
      reason: null,
      pausedAt: null,
      resetAt: null,
      consecutiveRateLimits: 0,
    };
    memoryCache.set(provider, reset);
    if (persistToStore) {
      await store.saveState(reset);
    }
  }

  async function getAllStatuses(): Promise<QuotaCircuitState[]> {
    return Promise.all([getStatus(OAuthProvider.CRM), getStatus(OAuthProvider.ZOHO_BOOKS)]);
  }

  return {
    getStatus,
    recordRateLimit,
    recordSuccess,
    getAllStatuses,
  };
}

function isDailyLimitHint(message?: string | null): boolean {
  return Boolean(
    message && /\b(daily|day|24.?hour|quota exhausted|limit exceeded|maximum limit)\b/i.test(message)
  );
}

export const zohoQuotaGuard = createZohoQuotaGuard();
export type ZohoQuotaGuard = ReturnType<typeof createZohoQuotaGuard>;
