import crypto from 'node:crypto';
import {
  DealIntegrationStatus,
  EventSource,
  IntegrationEventStatus,
  InvoiceStatus,
  MilestoneInvoiceStatus,
  MilestoneTriggerStatus,
  OutboxEventStatus,
  PaymentStatus,
  Prisma,
  type Deal,
  type Invoice,
  type Milestone,
  type OutboxEvent,
  type Payment,
  type PaymentAllocation,
  type SalesOrder,
} from '@prisma/client';
import { env } from '../../config/env';
import { prisma } from '../../lib/prisma';
import { redactErrorMessage, redactSensitiveData } from '../../lib/redaction';
import { AppError } from '../../middleware/errorHandler';
import { roundCurrency, toDecimal } from '../finance/financialCalculator';
import { SCHEDULED_INVOICE_EVENT_TYPE } from '../invoices/milestoneInvoiceService';

export type DealLifecycleHoldAction = 'APPROVE_CONTINUATION' | 'CANCEL_FUTURE_MILESTONES';

export interface DealLifecycleSnapshot {
  deal: Deal & {
    salesOrders: SalesOrder[];
    milestones: Milestone[];
  };
  invoices: Array<
    Invoice & {
      paymentAllocations: Array<PaymentAllocation & { payment: Payment }>;
    }
  >;
  scheduledOutboxEvents: OutboxEvent[];
}

export interface DealChangeEvaluationInput {
  crmDealId: string;
  crmStage?: string | null;
  crmAmount?: number | string | null;
  source: 'CRM_WEBHOOK' | 'SCHEDULED_CHECK';
  externalEventId?: string | null;
  correlationId?: string;
}

export interface DealChangeEvaluationResult {
  crmDealId: string;
  action: 'UNCHANGED' | 'PLACED_ON_HOLD';
  stageChanged: boolean;
  amountChanged: boolean;
  amountDelta: string | null;
  affectedUninvoicedAmount: string | null;
  hasIssuedInvoices: boolean;
  hasRecordedPayments: boolean;
  heldMilestonesCount: number;
  integrationStatus: DealIntegrationStatus;
  reason: string | null;
}

export interface ResolveDealHoldInput {
  crmDealId: string;
  action: DealLifecycleHoldAction;
  revisedSubtotalAmount?: number | string;
  notes?: string;
  correlationId?: string;
}

export interface ResolveDealHoldResult {
  crmDealId: string;
  action: DealLifecycleHoldAction;
  integrationStatus: DealIntegrationStatus;
  restoredOutboxJobs: number;
  skippedMilestones: number;
  revisedMilestonesCount?: number;
  correlationId: string;
}

export interface DealLifecycleRepository {
  loadSnapshot(crmDealId: string): Promise<DealLifecycleSnapshot | null>;
  placeDealOnHold(params: {
    dealId: string;
    reason: string;
    pausedOutboxIds: string[];
    correlationId: string;
    eventType: string;
    eventSource: EventSource;
    idempotencyKey: string;
    externalEventId: string | null;
    payload: Prisma.InputJsonValue;
  }): Promise<void>;
  resolveDealHold(params: {
    dealId: string;
    newIntegrationStatus: DealIntegrationStatus;
    restoredOutboxIds: string[];
    skippedMilestoneIds: string[];
    deadLetterOutboxIds: string[];
    revisedMilestones?: Array<{
      id: string;
      subtotalAmount: Prisma.Decimal;
      taxAmount: Prisma.Decimal;
      simulatedVatAmount: Prisma.Decimal;
      amount: Prisma.Decimal;
    }>;
    notes: string | null;
    correlationId: string;
    idempotencyKey: string;
    payload: Prisma.InputJsonValue;
  }): Promise<void>;
}

const ZERO = new Prisma.Decimal('0.00');

export function verifyCrmWebhookSecret(params: {
  providedSecret?: string;
  expectedSecret?: string;
}): void {
  const expected = params.expectedSecret ?? env.CRM_WEBHOOK_SECRET;
  if (!expected) {
    throw new AppError(
      'CRM webhook secret (CRM_WEBHOOK_SECRET) is not configured',
      503,
      'CRM_WEBHOOK_SECRET_NOT_CONFIGURED'
    );
  }
  const provided = params.providedSecret?.trim();
  if (!provided) {
    throw new AppError('Missing CRM webhook authentication secret', 401, 'INVALID_CRM_WEBHOOK_SECRET');
  }
  const expBuf = Buffer.from(expected, 'utf8');
  const provBuf = Buffer.from(provided, 'utf8');
  if (expBuf.length !== provBuf.length || !crypto.timingSafeEqual(expBuf, provBuf)) {
    throw new AppError('Invalid CRM webhook authentication secret', 401, 'INVALID_CRM_WEBHOOK_SECRET');
  }
}

export const prismaDealLifecycleRepository: DealLifecycleRepository = {
  async loadSnapshot(crmDealId) {
    const deal = await prisma.deal.findUnique({
      where: { crmDealId },
      include: {
        salesOrders: { orderBy: { createdAt: 'desc' } },
        milestones: { orderBy: { sequenceOrder: 'asc' } },
      },
    });
    if (!deal) return null;

    const salesOrderIds = deal.salesOrders.map((s) => s.id);
    const milestoneIds = deal.milestones.map((m) => m.id);
    const invoices =
      salesOrderIds.length > 0 || milestoneIds.length > 0
        ? await prisma.invoice.findMany({
            where: {
              OR: [
                ...(salesOrderIds.length > 0 ? [{ salesOrderId: { in: salesOrderIds } }] : []),
                ...(milestoneIds.length > 0 ? [{ milestoneId: { in: milestoneIds } }] : []),
              ],
            },
            include: {
              paymentAllocations: { include: { payment: true } },
            },
            orderBy: { createdAt: 'asc' },
          })
        : [];

    const scheduledOutboxEvents =
      milestoneIds.length > 0
        ? await prisma.outboxEvent.findMany({
            where: {
              aggregateId: { in: milestoneIds },
              eventType: SCHEDULED_INVOICE_EVENT_TYPE,
            },
          })
        : [];

    return { deal, invoices, scheduledOutboxEvents };
  },

  async placeDealOnHold(params) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('deal_lifecycle'::text), hashtext(${params.dealId}::text))`;

      await tx.deal.update({
        where: { id: params.dealId },
        data: {
          integrationStatus: DealIntegrationStatus.ON_HOLD,
          lastError: params.reason,
        },
      });

      if (params.pausedOutboxIds.length > 0) {
        await tx.outboxEvent.updateMany({
          where: {
            id: { in: params.pausedOutboxIds },
            status: OutboxEventStatus.PENDING,
          },
          data: {
            status: OutboxEventStatus.FAILED,
            lastError: params.reason,
          },
        });
      }

      await tx.integrationEvent.upsert({
        where: { idempotencyKey: params.idempotencyKey },
        create: {
          source: params.eventSource,
          eventType: params.eventType,
          externalEventId: params.externalEventId,
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          payload: params.payload,
          status: IntegrationEventStatus.PROCESSED,
          attempts: 1,
          processedAt: new Date(),
        },
        update: {
          correlationId: params.correlationId,
          payload: params.payload,
          status: IntegrationEventStatus.PROCESSED,
          processedAt: new Date(),
        },
      });
    });
  },

  async resolveDealHold(params) {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('deal_lifecycle'::text), hashtext(${params.dealId}::text))`;

      await tx.deal.update({
        where: { id: params.dealId },
        data: {
          integrationStatus: params.newIntegrationStatus,
          lastError: params.notes,
        },
      });

      if (params.restoredOutboxIds.length > 0) {
        await tx.outboxEvent.updateMany({
          where: { id: { in: params.restoredOutboxIds }, status: OutboxEventStatus.FAILED },
          data: {
            status: OutboxEventStatus.PENDING,
            lastError: null,
          },
        });
      }

      if (params.skippedMilestoneIds.length > 0) {
        await tx.milestone.updateMany({
          where: {
            id: { in: params.skippedMilestoneIds },
            invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
          },
          data: {
            triggerStatus: MilestoneTriggerStatus.SKIPPED,
            lastError: params.notes ?? 'Future milestone cancelled by operator resolution',
          },
        });
      }

      if (params.deadLetterOutboxIds.length > 0) {
        await tx.outboxEvent.updateMany({
          where: {
            id: { in: params.deadLetterOutboxIds },
            status: { in: [OutboxEventStatus.PENDING, OutboxEventStatus.FAILED] },
          },
          data: {
            status: OutboxEventStatus.DEAD_LETTER,
            lastError: params.notes ?? 'Cancelled by operator resolution',
          },
        });
      }

      if (params.revisedMilestones && params.revisedMilestones.length > 0) {
        for (const rev of params.revisedMilestones) {
          await tx.milestone.updateMany({
            where: {
              id: rev.id,
              invoiceStatus: MilestoneInvoiceStatus.NOT_INVOICED,
            },
            data: {
              subtotalAmount: rev.subtotalAmount,
              taxAmount: rev.taxAmount,
              simulatedVatAmount: rev.simulatedVatAmount,
              amount: rev.amount,
            },
          });
        }
      }

      await tx.integrationEvent.create({
        data: {
          source: EventSource.SYSTEM,
          eventType: 'deal.hold_resolved',
          idempotencyKey: params.idempotencyKey,
          correlationId: params.correlationId,
          payload: params.payload,
          status: IntegrationEventStatus.PROCESSED,
          attempts: 1,
          processedAt: new Date(),
        },
      });
    });
  },
};

export function createDealLifecycleService(
  deps: {
    repository?: DealLifecycleRepository;
    now?: () => Date;
  } = {}
) {
  const repository = deps.repository ?? prismaDealLifecycleRepository;
  const now = deps.now ?? (() => new Date());

  return {
    /**
     * Evaluates whether a CRM Deal was reopened (Stage != 'Closed Won') or its contract Amount
     * changed after Sales Order creation. Never mutates issued invoices; places future milestones
     * ON_HOLD and records an audit event until operator resolution.
     */
    async evaluateAndHandleCrmDealChange(
      input: DealChangeEvaluationInput
    ): Promise<DealChangeEvaluationResult> {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const snapshot = await repository.loadSnapshot(input.crmDealId);
      if (!snapshot) {
        return {
          crmDealId: input.crmDealId,
          action: 'UNCHANGED',
          stageChanged: false,
          amountChanged: false,
          amountDelta: null,
          affectedUninvoicedAmount: null,
          hasIssuedInvoices: false,
          hasRecordedPayments: false,
          heldMilestonesCount: 0,
          integrationStatus: DealIntegrationStatus.PENDING,
          reason: null,
        };
      }

      const { deal, invoices, scheduledOutboxEvents } = snapshot;
      const hasSalesOrder = deal.salesOrders.some((so) => Boolean(so.zohoSalesOrderId));
      if (!hasSalesOrder) {
        return {
          crmDealId: input.crmDealId,
          action: 'UNCHANGED',
          stageChanged: false,
          amountChanged: false,
          amountDelta: null,
          affectedUninvoicedAmount: null,
          hasIssuedInvoices: false,
          hasRecordedPayments: false,
          heldMilestonesCount: 0,
          integrationStatus: deal.integrationStatus,
          reason: null,
        };
      }

      const stageChanged =
        typeof input.crmStage === 'string' &&
        input.crmStage.trim() !== '' &&
        input.crmStage.trim() !== 'Closed Won';

      const crmAmountDecimal =
        input.crmAmount !== undefined && input.crmAmount !== null && input.crmAmount !== ''
          ? roundCurrency(toDecimal(String(input.crmAmount)))
          : null;
      const localSubtotal = roundCurrency(toDecimal(deal.dealValue));
      const amountChanged = Boolean(crmAmountDecimal && !crmAmountDecimal.equals(localSubtotal));

      const activeInvoices = invoices.filter(
        (i) => i.status !== InvoiceStatus.VOID && i.status !== InvoiceStatus.DELETED
      );
      const hasIssuedInvoices = activeInvoices.length > 0;
      const hasRecordedPayments = activeInvoices.some((i) =>
        i.paymentAllocations.some(
          (a) => a.payment.status !== PaymentStatus.VOID && toDecimal(a.allocatedAmount).gt(ZERO)
        )
      );

      if (!stageChanged && !amountChanged) {
        return {
          crmDealId: input.crmDealId,
          action: 'UNCHANGED',
          stageChanged: false,
          amountChanged: false,
          amountDelta: null,
          affectedUninvoicedAmount: null,
          hasIssuedInvoices,
          hasRecordedPayments,
          heldMilestonesCount: 0,
          integrationStatus: deal.integrationStatus,
          reason: null,
        };
      }

      const discrepancies: string[] = [];
      if (stageChanged) {
        discrepancies.push(`CRM stage changed from "Closed Won" to "${input.crmStage}"`);
      }
      const amountDeltaDecimal =
        amountChanged && crmAmountDecimal ? crmAmountDecimal.sub(localSubtotal) : null;
      if (amountChanged && crmAmountDecimal) {
        discrepancies.push(
          `CRM contract subtotal changed from ${localSubtotal.toFixed(2)} to ${crmAmountDecimal.toFixed(2)} ${deal.currency}`
        );
      }

      const reason = [
        ...discrepancies,
        `after Sales Order creation (issuedInvoices=${activeInvoices.length}, hasPayments=${hasRecordedPayments}).`,
        'Issued invoices preserved unchanged; future milestone invoicing held pending operator resolution.',
      ].join(' ');

      const futurePendingMilestones = deal.milestones.filter(
        (m) => m.invoiceStatus === MilestoneInvoiceStatus.NOT_INVOICED
      );
      const affectedUninvoicedDecimal = futurePendingMilestones.reduce(
        (acc, m) => acc.add(roundCurrency(toDecimal(m.amount))),
        ZERO
      );
      const pausedOutboxIds = scheduledOutboxEvents
        .filter((o) => o.status === OutboxEventStatus.PENDING)
        .map((o) => o.id);

      const eventType = stageChanged ? 'deal.reopened' : 'deal.contract_amount_changed';
      const idempotencyKey = input.externalEventId
        ? `crm-lifecycle:ext:${input.externalEventId}`
        : `crm-lifecycle:${input.crmDealId}:${eventType}:${input.crmStage ?? ''}:${crmAmountDecimal?.toFixed(2) ?? ''}`;

      await repository.placeDealOnHold({
        dealId: deal.id,
        reason,
        pausedOutboxIds,
        correlationId,
        eventType,
        eventSource: input.source === 'CRM_WEBHOOK' ? EventSource.CRM : EventSource.SYSTEM,
        idempotencyKey,
        externalEventId: input.externalEventId ?? null,
        payload: redactSensitiveData({
          crmDealId: input.crmDealId,
          source: input.source,
          stageChanged,
          amountChanged,
          crmStage: input.crmStage ?? null,
          previousSubtotal: localSubtotal.toFixed(2),
          crmAmount: crmAmountDecimal?.toFixed(2) ?? null,
          amountDelta: amountDeltaDecimal?.toFixed(2) ?? null,
          affectedUninvoicedAmount: affectedUninvoicedDecimal.toFixed(2),
          hasIssuedInvoices,
          hasRecordedPayments,
          pausedOutboxCount: pausedOutboxIds.length,
          detectedAt: now().toISOString(),
        }) as Prisma.InputJsonValue,
      });

      return {
        crmDealId: input.crmDealId,
        action: 'PLACED_ON_HOLD',
        stageChanged,
        amountChanged,
        amountDelta: amountDeltaDecimal?.toFixed(2) ?? null,
        affectedUninvoicedAmount: affectedUninvoicedDecimal.toFixed(2),
        hasIssuedInvoices,
        hasRecordedPayments,
        heldMilestonesCount: futurePendingMilestones.length,
        integrationStatus: DealIntegrationStatus.ON_HOLD,
        reason,
      };
    },

    /**
     * Explicit operator resolution for a Deal placed ON_HOLD due to reopen/contract mismatch.
     */
    async resolveDealHold(input: ResolveDealHoldInput): Promise<ResolveDealHoldResult> {
      const correlationId = input.correlationId ?? crypto.randomUUID();
      const snapshot = await repository.loadSnapshot(input.crmDealId);
      if (!snapshot) {
        throw new AppError(`Deal ${input.crmDealId} was not found`, 404, 'DEAL_NOT_FOUND');
      }
      if (snapshot.deal.integrationStatus !== DealIntegrationStatus.ON_HOLD) {
        throw new AppError(
          `Deal ${input.crmDealId} is in status ${snapshot.deal.integrationStatus}, expected ON_HOLD`,
          409,
          'DEAL_NOT_ON_HOLD'
        );
      }

      const uninvoicedMilestones = snapshot.deal.milestones.filter(
        (m) => m.invoiceStatus === MilestoneInvoiceStatus.NOT_INVOICED
      );

      if (input.action === 'APPROVE_CONTINUATION') {
        const pausedOutboxIds = snapshot.scheduledOutboxEvents
          .filter((o) => o.status === OutboxEventStatus.FAILED)
          .map((o) => o.id);

        const revisedSubtotal =
          input.revisedSubtotalAmount !== undefined && input.revisedSubtotalAmount !== null && input.revisedSubtotalAmount !== ''
            ? roundCurrency(toDecimal(String(input.revisedSubtotalAmount)))
            : null;
        const revisedMilestones = revisedSubtotal
          ? uninvoicedMilestones.map((m) => {
              const pct = toDecimal(m.percentage).div(100);
              const sub = roundCurrency(revisedSubtotal.mul(pct));
              const vatRateDec = toDecimal(snapshot.deal.vatRate).div(100);
              const tax =
                snapshot.deal.taxMode === 'NATIVE_UAE_VAT'
                  ? roundCurrency(sub.mul(vatRateDec))
                  : ZERO;
              const simVat =
                snapshot.deal.taxMode === 'DEMO_SIMULATED_VAT'
                  ? roundCurrency(sub.mul(vatRateDec))
                  : ZERO;
              return {
                id: m.id,
                subtotalAmount: sub,
                taxAmount: tax,
                simulatedVatAmount: simVat,
                amount: roundCurrency(sub.add(tax).add(simVat)),
              };
            })
          : [];

        await repository.resolveDealHold({
          dealId: snapshot.deal.id,
          newIntegrationStatus: DealIntegrationStatus.SYNCED,
          restoredOutboxIds: pausedOutboxIds,
          skippedMilestoneIds: [],
          deadLetterOutboxIds: [],
          ...(revisedMilestones.length > 0 ? { revisedMilestones } : {}),
          notes: input.notes
            ? redactErrorMessage(`Operator approved continuation: ${input.notes}`) ?? null
            : null,
          correlationId,
          idempotencyKey: `crm-lifecycle:resolve:${input.crmDealId}:${crypto.randomUUID()}`,
          payload: redactSensitiveData({
            crmDealId: input.crmDealId,
            action: input.action,
            restoredOutboxCount: pausedOutboxIds.length,
            revisedSubtotalAmount: revisedSubtotal?.toFixed(2) ?? null,
            revisedMilestonesCount: revisedMilestones.length,
            notes: input.notes ?? null,
            resolvedAt: now().toISOString(),
          }) as Prisma.InputJsonValue,
        });

        return {
          crmDealId: input.crmDealId,
          action: input.action,
          integrationStatus: DealIntegrationStatus.SYNCED,
          restoredOutboxJobs: pausedOutboxIds.length,
          skippedMilestones: 0,
          revisedMilestonesCount: revisedMilestones.length,
          correlationId,
        };
      }

      // CANCEL_FUTURE_MILESTONES
      const skippedMilestoneIds = uninvoicedMilestones.map((m) => m.id);
      const deadLetterOutboxIds = snapshot.scheduledOutboxEvents
        .filter((o) => o.status === OutboxEventStatus.PENDING || o.status === OutboxEventStatus.FAILED)
        .map((o) => o.id);

      const hasIssuedInvoices = snapshot.invoices.some(
        (i) => i.status !== InvoiceStatus.VOID && i.status !== InvoiceStatus.DELETED
      );
      const finalStatus = hasIssuedInvoices
        ? DealIntegrationStatus.PARTIAL
        : DealIntegrationStatus.SYNCED;

      const cancelNote =
        redactErrorMessage(
          `Operator cancelled ${skippedMilestoneIds.length} future un-invoiced milestone(s)${input.notes ? `: ${input.notes}` : ''}`
        ) ?? 'Operator cancelled future un-invoiced milestones';

      await repository.resolveDealHold({
        dealId: snapshot.deal.id,
        newIntegrationStatus: finalStatus,
        restoredOutboxIds: [],
        skippedMilestoneIds,
        deadLetterOutboxIds,
        notes: cancelNote,
        correlationId,
        idempotencyKey: `crm-lifecycle:resolve:${input.crmDealId}:${crypto.randomUUID()}`,
        payload: redactSensitiveData({
          crmDealId: input.crmDealId,
          action: input.action,
          skippedMilestones: skippedMilestoneIds.length,
          deadLetterOutboxCount: deadLetterOutboxIds.length,
          notes: input.notes ?? null,
          resolvedAt: now().toISOString(),
        }) as Prisma.InputJsonValue,
      });

      return {
        crmDealId: input.crmDealId,
        action: input.action,
        integrationStatus: finalStatus,
        restoredOutboxJobs: 0,
        skippedMilestones: skippedMilestoneIds.length,
        correlationId,
      };
    },
  };
}

export const dealLifecycleService = createDealLifecycleService();
