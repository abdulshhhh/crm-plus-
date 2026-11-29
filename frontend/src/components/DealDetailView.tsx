import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, KeyRound, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import {
  fetchDealDetail,
  resolveDealHold,
  retryIntegrationEvent,
  type DealDetailResponse,
} from '@/lib/api';
import {
  formatCurrency,
  formatDateTime,
  formatPercent,
  formatShortDate,
} from '@/lib/format';

interface DealDetailViewProps {
  crmDealId: string;
  operatorApiKey: string;
  onSetOperatorApiKey: (value: string) => void;
  onBack: () => void;
  onDataUpdated: () => void;
}

export function DealDetailView({
  crmDealId,
  operatorApiKey,
  onSetOperatorApiKey,
  onBack,
  onDataUpdated,
}: DealDetailViewProps) {
  const [detail, setDetail] = useState<DealDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryingEventId, setRetryingEventId] = useState<string | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [showKeyPrompt, setShowKeyPrompt] = useState(false);

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchDealDetail(crmDealId);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load deal details');
    } finally {
      setLoading(false);
    }
  }, [crmDealId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const handleRetryEvent = async (eventId: string) => {
    if (!operatorApiKey.trim()) {
      setShowKeyPrompt(true);
      setRetryFeedback('Provide an operator API key to authorize retry.');
      return;
    }
    setRetryingEventId(eventId);
    setRetryFeedback(null);
    try {
      const res = await retryIntegrationEvent(eventId, operatorApiKey);
      setRetryFeedback(`Retried ${eventId} -> ${res.outcome}`);
      await loadDetail();
      onDataUpdated();
    } catch (err) {
      setRetryFeedback(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setRetryingEventId(null);
    }
  };

  if (loading && !detail) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Deals
        </Button>
        <Card>
          <CardHeader>
            <CardTitle>Loading deal {crmDealId}...</CardTitle>
          </CardHeader>
        </Card>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="space-y-4">
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Deals
        </Button>
        <Card className="border-red-200 bg-red-50">
          <CardHeader>
            <CardTitle className="text-red-900">Unable to load deal detail</CardTitle>
            <CardDescription className="text-red-700">{error ?? 'Deal not found'}</CardDescription>
          </CardHeader>
        </Card>
      </div>
    );
  }

  const { deal } = detail;
  const currency = deal.currency || 'AED';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <Button variant="outline" size="sm" onClick={onBack}>
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to Deals
          </Button>
          <div className="flex flex-wrap items-center gap-2 pt-2">
            <h2 className="text-2xl font-bold tracking-tight text-slate-900">{deal.title}</h2>
            <StatusBadge status={deal.integrationStatus} />
            <Badge variant="outline">{deal.taxMode}</Badge>
          </div>
          <p className="text-sm text-slate-600">
            Customer: <strong>{deal.customerName}</strong> · CRM Deal ID:{' '}
            <code>{deal.crmDealId}</code> · Stage: {deal.stage} · Go-live:{' '}
            {formatShortDate(deal.goLiveDate)}
          </p>
        </div>
      </div>

      {/* Demo Simulated Tax Disclosure Banner */}
      {deal.taxMode === 'DEMO_SIMULATED_VAT' && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader className="py-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline" className="border-amber-400 bg-amber-100 text-amber-950">
                DEMO_SIMULATED_VAT
              </Badge>
              <CardTitle className="text-sm font-semibold text-amber-950">
                Demo Tax Disclosure (Non-Tax Simulation)
              </CardTitle>
            </div>
            <CardDescription className="text-amber-900">
              Demo-only simulated charge. Not statutory UAE VAT. This organisation has no VAT
              registration/TRN. This is not a UAE Tax Invoice.
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {/* Sync Failure Banner for FAILED / error-flagged Deals */}
      {(deal.integrationStatus === 'FAILED' ||
        (deal.integrationStatus !== 'ON_HOLD' && Boolean(deal.lastError))) && (
        <Card className="border-red-300 bg-red-50">
          <CardHeader className="py-3">
            <CardTitle className="text-base text-red-950">
              Synchronization Failure ({deal.integrationStatus})
            </CardTitle>
            <CardDescription className="text-red-900">
              {deal.lastError ??
                'A synchronization step failed for this deal. Inspect Integration Event History below to retry after resolving the root cause.'}
            </CardDescription>
          </CardHeader>
        </Card>
      )}

      {/* Hold Resolution Banner for Reopened / Amount-Changed Deals */}
      {deal.integrationStatus === 'ON_HOLD' && (
        <Card className="border-amber-300 bg-amber-50">
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-amber-950">
              Future Milestone Invoicing Held Pending Operator Resolution
            </CardTitle>
            <CardDescription className="text-amber-900">
              {deal.lastError ??
                'Deal stage or contract amount changed after Sales Order creation.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                if (!operatorApiKey.trim()) {
                  setShowKeyPrompt(true);
                  setRetryFeedback('Provide an operator API key to resolve this deal hold.');
                  return;
                }
                try {
                  const res = await resolveDealHold(
                    deal.crmDealId,
                    'APPROVE_CONTINUATION',
                    operatorApiKey
                  );
                  setRetryFeedback(`Hold resolved (${res.action}) -> ${res.integrationStatus}`);
                  await loadDetail();
                  onDataUpdated();
                } catch (err) {
                  setRetryFeedback(err instanceof Error ? err.message : 'Hold resolution failed');
                }
              }}
            >
              Approve Continuation
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                if (!operatorApiKey.trim()) {
                  setShowKeyPrompt(true);
                  setRetryFeedback('Provide an operator API key to resolve this deal hold.');
                  return;
                }
                try {
                  const res = await resolveDealHold(
                    deal.crmDealId,
                    'CANCEL_FUTURE_MILESTONES',
                    operatorApiKey
                  );
                  setRetryFeedback(
                    `Future milestones cancelled (${res.skippedMilestones} skipped) -> ${res.integrationStatus}`
                  );
                  await loadDetail();
                  onDataUpdated();
                } catch (err) {
                  setRetryFeedback(err instanceof Error ? err.message : 'Hold resolution failed');
                }
              }}
            >
              Cancel Future Milestones
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Financial Breakdown */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Financial Breakdown</CardTitle>
          <CardDescription>
            Contract revenue, VAT / simulated billing split, collections &amp; remaining milestone balance
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-6">
          <div className="rounded-md border bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Contract Subtotal</div>
            <div className="mt-1 font-semibold tabular-nums">
              {formatCurrency(deal.contractSubtotalAmount, currency)}
            </div>
          </div>
          <div className="rounded-md border bg-slate-50 p-3">
            <div className="text-xs text-slate-500">Actual Statutory VAT</div>
            <div className="mt-1 font-semibold tabular-nums">
              {formatCurrency(deal.actualTaxAmount, currency)}
            </div>
          </div>
          <div
            className={
              deal.taxMode === 'DEMO_SIMULATED_VAT'
                ? 'rounded-md border border-amber-200 bg-amber-50/70 p-3'
                : 'rounded-md border bg-slate-50 p-3'
            }
          >
            <div
              className={
                deal.taxMode === 'DEMO_SIMULATED_VAT'
                  ? 'text-xs text-amber-900'
                  : 'text-xs text-slate-500'
              }
            >
              Simulated Charge (Not Tax)
            </div>
            <div
              className={
                deal.taxMode === 'DEMO_SIMULATED_VAT'
                  ? 'mt-1 font-semibold tabular-nums text-amber-950'
                  : 'mt-1 font-semibold tabular-nums'
              }
            >
              {formatCurrency(deal.simulatedVatAmount, currency)}
            </div>
          </div>
          <div className="rounded-md border bg-slate-50 p-3">
            <div className="text-xs text-slate-500">
              Sales Order Total ({formatPercent(deal.invoicedPercentage)} invoiced)
            </div>
            <div className="mt-1 font-semibold tabular-nums">
              {formatCurrency(deal.salesOrderTotal, currency)}
            </div>
          </div>
          <div className="rounded-md border bg-emerald-50/70 p-3">
            <div className="text-xs text-emerald-800">
              Collected ({formatPercent(deal.collectedPercentage)})
            </div>
            <div className="mt-1 font-semibold tabular-nums text-emerald-900">
              {formatCurrency(deal.totalCollected, currency)}
            </div>
          </div>
          <div className="rounded-md border bg-slate-50 p-3">
            <div className="text-xs text-slate-500">
              Unpaid ({deal.outstandingInvoiceCount} open) / Uninvoiced
            </div>
            <div className="mt-1 font-semibold tabular-nums">
              {formatCurrency(deal.unpaidInvoicedAmount, currency)} /{' '}
              {formatCurrency(deal.uninvoicedAmount, currency)}
            </div>
            <div className="mt-1 text-xs text-slate-600">
              Next due: {formatShortDate(deal.nextDueDate)} ·{' '}
              {Number(deal.overdueAmount) > 0 ? (
                <span className="font-semibold text-red-700">
                  Overdue {formatCurrency(deal.overdueAmount, currency)}
                </span>
              ) : (
                <span className="text-emerald-700">Not overdue</span>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Sales Orders */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Sales Order</CardTitle>
        </CardHeader>
        <CardContent>
          {detail.salesOrders.length === 0 ? (
            <p className="text-sm text-slate-500">No Sales Order synced yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-4">SO Number</th>
                    <th className="py-2 pr-4">Zoho SO ID</th>
                    <th className="py-2 pr-4">Tax Mode</th>
                    <th className="py-2 pr-4 text-right">Subtotal</th>
                    <th className="py-2 pr-4 text-right">Statutory VAT</th>
                    <th className="py-2 pr-4 text-right">Sim Charge (Not Tax)</th>
                    <th className="py-2 pr-4 text-right">Total</th>
                    <th className="py-2 pr-4">Synced At</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {detail.salesOrders.map((so) => (
                    <tr key={so.id}>
                      <td className="py-2.5 pr-4 font-medium">{so.zohoSalesOrderNumber ?? '—'}</td>
                      <td className="py-2.5 pr-4 font-mono text-xs">{so.zohoSalesOrderId ?? '—'}</td>
                      <td className="py-2.5 pr-4">
                        <Badge
                          variant="outline"
                          className={
                            so.taxMode === 'DEMO_SIMULATED_VAT'
                              ? 'border-amber-300 bg-amber-50 text-amber-900'
                              : ''
                          }
                        >
                          {so.taxMode === 'DEMO_SIMULATED_VAT' ? 'Demo Sim (Not Tax)' : so.taxMode}
                        </Badge>
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">
                        {formatCurrency(so.subtotalAmount, so.currency)}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">
                        {formatCurrency(so.taxAmount, so.currency)}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums text-amber-900">
                        {formatCurrency(so.simulatedVatAmount, so.currency)}
                      </td>
                      <td className="py-2.5 pr-4 text-right font-semibold tabular-nums">
                        {formatCurrency(so.totalAmount, so.currency)}
                      </td>
                      <td className="py-2.5 pr-4 text-xs text-slate-600">
                        {formatDateTime(so.syncedAt)}
                      </td>
                      <td className="py-2.5">
                        <StatusBadge status={so.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Milestone Invoices */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Milestone Schedule &amp; Invoices</CardTitle>
          <CardDescription>50 / 30 / 20 billing schedule and linked Zoho Books invoices</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">#</th>
                  <th className="py-2 pr-4">Milestone</th>
                  <th className="py-2 pr-4 text-right">Share</th>
                  <th className="py-2 pr-4 text-right">Scheduled Amount</th>
                  <th className="py-2 pr-4">Due Date</th>
                  <th className="py-2 pr-4">Trigger</th>
                  <th className="py-2">Billing Status</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {detail.milestones.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 pr-4 tabular-nums">{m.sequenceOrder}</td>
                    <td className="py-2.5 pr-4 font-medium">{m.label ?? m.milestoneType}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">
                      {formatPercent(m.percentage)}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-medium tabular-nums">
                      {formatCurrency(m.amount, currency)}
                    </td>
                    <td className="py-2.5 pr-4 text-xs">{formatShortDate(m.dueDate)}</td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={m.triggerStatus} />
                    </td>
                    <td className="py-2.5">
                      <StatusBadge status={m.invoiceStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="border-t pt-4">
            <h4 className="mb-2 text-sm font-semibold text-slate-800">Issued Invoices</h4>
            {detail.invoices.length === 0 ? (
              <p className="text-sm text-slate-500">No invoices generated for this deal yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b text-xs uppercase text-slate-500">
                      <th className="py-2 pr-4">Invoice #</th>
                      <th className="py-2 pr-4">Zoho ID</th>
                      <th className="py-2 pr-4">Tax Mode</th>
                      <th className="py-2 pr-4">Issued</th>
                      <th className="py-2 pr-4">Due</th>
                      <th className="py-2 pr-4 text-right">Subtotal</th>
                      <th className="py-2 pr-4 text-right">Statutory VAT</th>
                      <th className="py-2 pr-4 text-right">Sim Charge (Not Tax)</th>
                      <th className="py-2 pr-4 text-right">Total</th>
                      <th className="py-2 pr-4 text-right">Balance Due</th>
                      <th className="py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {detail.invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td className="py-2.5 pr-4 font-medium">{inv.zohoInvoiceNumber ?? '—'}</td>
                        <td className="py-2.5 pr-4 font-mono text-xs">{inv.zohoInvoiceId ?? '—'}</td>
                        <td className="py-2.5 pr-4">
                          <Badge
                            variant="outline"
                            className={
                              inv.taxMode === 'DEMO_SIMULATED_VAT'
                                ? 'border-amber-300 bg-amber-50 text-amber-900'
                                : ''
                            }
                          >
                            {inv.taxMode === 'DEMO_SIMULATED_VAT'
                              ? 'Demo Sim (Not Tax)'
                              : inv.taxMode}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-4 text-xs">{formatShortDate(inv.issuedAt)}</td>
                        <td className="py-2.5 pr-4 text-xs">{formatShortDate(inv.dueDate)}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {formatCurrency(inv.subtotalAmount, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {formatCurrency(inv.taxAmount, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4 text-right tabular-nums text-amber-900">
                          {formatCurrency(inv.simulatedVatAmount, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4 text-right font-semibold tabular-nums">
                          {formatCurrency(inv.amount, inv.currency)}
                        </td>
                        <td className="py-2.5 pr-4 text-right font-semibold tabular-nums">
                          {formatCurrency(inv.balanceDue, inv.currency)}
                        </td>
                        <td className="py-2.5">
                          <StatusBadge status={inv.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Payments & Allocations */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Payments &amp; Allocations</CardTitle>
        </CardHeader>
        <CardContent>
          {detail.payments.length === 0 ? (
            <p className="text-sm text-slate-500">No customer payments allocated to this deal yet.</p>
          ) : (
            <div className="space-y-3">
              {detail.payments.map((pay) => (
                <div key={pay.id} className="rounded-md border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold">
                        Payment #{pay.zohoPaymentNumber ?? pay.zohoPaymentId}
                      </span>{' '}
                      <span className="font-mono text-xs text-slate-500">
                        ({pay.zohoPaymentId})
                      </span>
                      <div className="text-xs text-slate-500">
                        Date: {formatShortDate(pay.paymentDate)} · Mode: {pay.paymentMode ?? '—'} ·
                        Ref: {pay.referenceNumber ?? '—'}
                      </div>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="text-right tabular-nums">
                        <div className="font-semibold">{formatCurrency(pay.amount, pay.currency)}</div>
                        <div className="text-xs text-slate-500">
                          Unallocated: {formatCurrency(pay.unallocatedAmount, pay.currency)}
                        </div>
                      </div>
                      <StatusBadge status={pay.status} />
                    </div>
                  </div>
                  {pay.allocations.length > 0 && (
                    <div className="mt-2 border-t pt-2 text-xs text-slate-600">
                      {pay.allocations.map((a) => (
                        <div key={a.id} className="flex justify-between py-0.5">
                          <span>
                            Applied to{' '}
                            <strong>{a.zohoInvoiceNumber ?? a.zohoInvoiceId ?? a.invoiceId}</strong>
                          </span>
                          <span className="font-medium tabular-nums">
                            {formatCurrency(a.allocatedAmount, pay.currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Integration Event History */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Integration Event History</CardTitle>
            <CardDescription>
              Webhook events and outbox jobs associated with this deal
            </CardDescription>
          </div>
          {!operatorApiKey && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowKeyPrompt((prev) => !prev)}
            >
              <KeyRound className="h-3.5 w-3.5" />
              Authorize Retry
            </Button>
          )}
        </CardHeader>
        <CardContent className="space-y-3">
          {showKeyPrompt && !operatorApiKey && (
            <form
              className="flex flex-wrap gap-2 rounded-md border bg-slate-50 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!keyDraft.trim()) return;
                onSetOperatorApiKey(keyDraft.trim());
                setKeyDraft('');
                setShowKeyPrompt(false);
                setRetryFeedback(null);
              }}
            >
              <input
                type="password"
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder="Enter operator API key (kept in memory only)"
                className="h-9 min-w-[240px] flex-1 rounded-md border border-input bg-white px-3 text-sm"
              />
              <Button type="submit" size="sm">
                Unlock Session
              </Button>
            </form>
          )}
          {retryFeedback && (
            <div className="rounded-md border bg-slate-50 px-3 py-2 text-xs text-slate-800">
              {retryFeedback}
            </div>
          )}

          {detail.integrationEvents.length === 0 ? (
            <p className="text-sm text-slate-500">No integration events recorded for this deal.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 pr-3">Kind</th>
                    <th className="py-2 pr-3">Event Type</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Attempts</th>
                    <th className="py-2 pr-3">Error</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {detail.integrationEvents.map((evt) => (
                    <tr key={evt.id}>
                      <td className="whitespace-nowrap py-2 pr-3 text-xs text-slate-600">
                        {formatDateTime(evt.receivedAt)}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge variant="outline">{evt.kind}</Badge>
                      </td>
                      <td className="py-2 pr-3 text-xs font-medium">{evt.eventType}</td>
                      <td className="py-2 pr-3">
                        <StatusBadge status={evt.status} />
                      </td>
                      <td className="py-2 pr-3 text-xs tabular-nums">
                        {evt.attempts}/{evt.maxAttempts}
                      </td>
                      <td className="max-w-xs truncate py-2 pr-3 text-xs text-slate-600">
                        {evt.lastError ?? '—'}
                      </td>
                      <td className="py-2 text-right">
                        {evt.retryable ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={retryingEventId === evt.id}
                            onClick={() => void handleRetryEvent(evt.id)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            Retry
                          </Button>
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
