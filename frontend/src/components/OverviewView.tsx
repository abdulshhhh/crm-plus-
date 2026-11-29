import { useEffect, useState } from 'react';
import { ArrowRight, KeyRound, Receipt, ShieldAlert, UserCheck, Wallet } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import {
  fetchAmbiguousCustomers,
  resolveCustomerMatch,
  type AmbiguousCustomerDto,
  type FinanceOverviewResponse,
  type FinanceSummaryResponse,
} from '@/lib/api';
import { formatCurrency, formatPercent, formatShortDate } from '@/lib/format';

interface OverviewViewProps {
  overview: FinanceOverviewResponse | null;
  summary: FinanceSummaryResponse | null;
  loading: boolean;
  error: string | null;
  operatorApiKey: string;
  onSetOperatorApiKey: (value: string) => void;
  onDataUpdated: () => void;
  onSelectDeal: (crmDealId: string) => void;
  onNavigateTab: (tab: 'deals' | 'collections' | 'logs') => void;
}

export function OverviewView({
  overview,
  summary,
  loading,
  error,
  operatorApiKey,
  onSetOperatorApiKey,
  onDataUpdated,
  onSelectDeal,
  onNavigateTab,
}: OverviewViewProps) {
  const [ambiguousCustomers, setAmbiguousCustomers] = useState<AmbiguousCustomerDto[]>([]);
  const [resolvingKey, setResolvingKey] = useState<string | null>(null);
  const [matchFeedback, setMatchFeedback] = useState<string | null>(null);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [draftKey, setDraftKey] = useState('');

  const ambiguousCount = overview?.operatorSummary?.ambiguousCustomersCount ?? 0;

  useEffect(() => {
    if (ambiguousCount <= 0) {
      setAmbiguousCustomers([]);
      return;
    }
    let cancelled = false;
    void fetchAmbiguousCustomers()
      .then((res) => {
        if (!cancelled) setAmbiguousCustomers(res.items);
      })
      .catch(() => {
        // Non-fatal: count banner still surfaces ambiguity
      });
    return () => {
      cancelled = true;
    };
  }, [ambiguousCount]);
  if (loading && !overview) {
    return (
      <div className="grid gap-4 md:grid-cols-3">
        {Array.from({ length: 6 }).map((_, idx) => (
          <Card key={idx}>
            <CardHeader className="pb-2">
              <div className="h-4 w-32 animate-pulse rounded bg-slate-200" />
            </CardHeader>
            <CardContent>
              <div className="h-7 w-40 animate-pulse rounded bg-slate-200" />
            </CardContent>
          </Card>
        ))}
      </div>
    );
  }

  if (error && !overview) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardHeader>
          <CardTitle className="text-red-900">Failed to load overview metrics</CardTitle>
          <CardDescription className="text-red-700">{error}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (!overview) {
    return null;
  }

  const currency = overview.currency || 'AED';
  const kpis = [
    {
      label: 'Total Sales Order Value',
      value: formatCurrency(overview.metrics.totalSalesOrderValue, currency),
      sub: `${overview.deals.length} tracked deal${overview.deals.length === 1 ? '' : 's'}`,
    },
    {
      label: 'Total Invoiced',
      value: formatCurrency(overview.metrics.totalInvoiced, currency),
      sub: `${formatPercent(overview.metrics.invoicedPercentage)} of Sales Orders`,
    },
    {
      label: 'Total Collected',
      value: formatCurrency(overview.metrics.totalCollected, currency),
      sub: `${formatPercent(overview.metrics.collectedPercentage)} collected overall`,
    },
    {
      label: 'Unpaid Invoiced Amount',
      value: formatCurrency(overview.metrics.unpaidInvoicedAmount, currency),
      sub: 'Open receivable balance',
    },
    {
      label: 'Uninvoiced Amount',
      value: formatCurrency(overview.metrics.uninvoicedAmount, currency),
      sub: 'Remaining scheduled milestones',
    },
    {
      label: 'Overdue Amount',
      value: formatCurrency(overview.metrics.overdueAmount, currency),
      sub:
        Number(overview.metrics.overdueAmount) > 0
          ? 'Requires collections follow-up'
          : 'No overdue balances',
      highlightDanger: Number(overview.metrics.overdueAmount) > 0,
    },
  ];

  const pausedQuotas = (overview.quotaStatus ?? []).filter((q) => q.isPaused);
  const op = overview.operatorSummary;
  const hasOperatorAttention =
    op &&
    (op.pendingOutboxJobs > 0 ||
      op.failedOutboxJobs > 0 ||
      op.failedWebhookEvents > 0 ||
      op.dealsOnHoldCount > 0 ||
      op.ambiguousCustomersCount > 0);

  return (
    <div className="space-y-6">
      {/* Zoho Quota Circuit Breaker Alert / Status */}
      {pausedQuotas.length > 0 && (
        <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-900">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <div className="font-semibold">Zoho API Quota Circuit Breaker Active</div>
            {pausedQuotas.map((q) => (
              <div key={q.provider}>
                {q.provider}: {q.reason ?? 'Rate limited'} (resets at {q.resetAt ?? 'cooldown expiry'})
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Operator Action & Queue Visibility Strip */}
      {hasOperatorAttention && op && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950">
          <div className="flex flex-wrap items-center gap-3">
            <span className="font-semibold">Operator Attention:</span>
            {op.pendingOutboxJobs > 0 && <span>{op.pendingOutboxJobs} pending job(s)</span>}
            {op.failedOutboxJobs > 0 && <span>{op.failedOutboxJobs} failed job(s)</span>}
            {op.failedWebhookEvents > 0 && <span>{op.failedWebhookEvents} failed webhook(s)</span>}
            {op.dealsOnHoldCount > 0 && <span>{op.dealsOnHoldCount} deal(s) ON_HOLD</span>}
            {op.ambiguousCustomersCount > 0 && (
              <span>{op.ambiguousCustomersCount} ambiguous customer match(es)</span>
            )}
          </div>
          <div className="flex gap-2">
            {op.dealsOnHoldCount > 0 && (
              <Button variant="outline" size="sm" onClick={() => onNavigateTab('deals')}>
                Review Deals
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('logs')}>
              Inspect Logs &amp; Events
            </Button>
          </div>
        </div>
      )}

      {/* Ambiguous Customer Match Resolution (Human Decision Required) */}
      {ambiguousCustomers.length > 0 && (
        <Card className="border-amber-300 bg-amber-50/40">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base text-amber-950">
                <UserCheck className="h-4 w-4" />
                Ambiguous Customer Matches Requiring Human Decision
              </CardTitle>
              <CardDescription className="text-amber-900">
                Multiple Zoho Books contacts matched. Select the exact contact to link before Sales
                Order creation.
              </CardDescription>
            </div>
            {!operatorApiKey && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setShowKeyInput((prev) => !prev)}
              >
                <KeyRound className="h-3.5 w-3.5" />
                Authorize Resolution
              </Button>
            )}
          </CardHeader>
          <CardContent className="space-y-3">
            {showKeyInput && !operatorApiKey && (
              <form
                className="flex flex-wrap gap-2 rounded-md border bg-white p-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!draftKey.trim()) return;
                  onSetOperatorApiKey(draftKey.trim());
                  setDraftKey('');
                  setShowKeyInput(false);
                  setMatchFeedback(null);
                }}
              >
                <input
                  type="password"
                  value={draftKey}
                  onChange={(e) => setDraftKey(e.target.value)}
                  placeholder="Enter operator API key (kept in memory only)"
                  className="h-9 min-w-[240px] flex-1 rounded-md border border-input bg-white px-3 text-sm"
                />
                <Button type="submit" size="sm">
                  Unlock Session
                </Button>
              </form>
            )}
            {matchFeedback && (
              <div className="rounded-md border bg-white px-3 py-2 text-xs text-slate-800">
                {matchFeedback}
              </div>
            )}
            {ambiguousCustomers.map((cust) => (
              <div key={cust.customerId} className="rounded-md border bg-white p-3 text-sm">
                <div className="font-semibold text-slate-900">
                  {cust.name}{' '}
                  <span className="font-mono text-xs font-normal text-slate-500">
                    (CRM Account: {cust.crmAccountId ?? '—'})
                  </span>
                </div>
                {cust.matchFailureReason && (
                  <p className="mt-0.5 text-xs text-slate-600">{cust.matchFailureReason}</p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  {cust.candidates.map((cand) => {
                    const btnKey = `${cust.crmAccountId ?? cust.customerId}:${cand.candidateZohoContactId}`;
                    return (
                      <Button
                        key={cand.candidateZohoContactId}
                        size="sm"
                        variant="outline"
                        disabled={!cust.crmAccountId || resolvingKey === btnKey}
                        onClick={async () => {
                          if (!cust.crmAccountId) return;
                          if (!operatorApiKey.trim()) {
                            setShowKeyInput(true);
                            setMatchFeedback(
                              'Provide an operator API key to resolve this customer match.'
                            );
                            return;
                          }
                          setResolvingKey(btnKey);
                          setMatchFeedback(null);
                          try {
                            const res = await resolveCustomerMatch(
                              cust.crmAccountId,
                              cand.candidateZohoContactId,
                              operatorApiKey
                            );
                            setMatchFeedback(
                              `Linked ${cust.name} to Books Contact ${res.zohoContactId} (${res.matchingStatus}).`
                            );
                            onDataUpdated();
                          } catch (err) {
                            setMatchFeedback(
                              err instanceof Error ? err.message : 'Customer match resolution failed'
                            );
                          } finally {
                            setResolvingKey(null);
                          }
                        }}
                      >
                        Link {cand.candidateName} ({cand.candidateZohoContactId}) · Score{' '}
                        {cand.matchScore}
                      </Button>
                    );
                  })}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      {/* Primary Financial KPIs */}
      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {kpis.map((kpi) => (
          <Card key={kpi.label} className={kpi.highlightDanger ? 'border-red-200' : ''}>
            <CardHeader className="pb-2">
              <CardDescription>{kpi.label}</CardDescription>
              <CardTitle
                className={`text-2xl tabular-nums ${
                  kpi.highlightDanger ? 'text-red-700' : 'text-slate-900'
                }`}
              >
                {kpi.value}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-slate-500">{kpi.sub}</p>
            </CardContent>
          </Card>
        ))}
      </section>

      {/* Tax Mode Separation Banner (when summary loaded) */}
      {summary && (
        <Card>
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">Tax &amp; Accounting Separation</CardTitle>
                <CardDescription>
                  Statutory UAE VAT vs. non-tax demo simulation reporting
                </CardDescription>
              </div>
              <Badge
                variant={
                  summary.configuredTaxMode === 'DEMO_SIMULATED_VAT' ? 'secondary' : 'outline'
                }
              >
                {summary.configuredTaxMode}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 text-sm sm:grid-cols-4">
              <div className="rounded-md border bg-slate-50 p-3">
                <div className="text-xs text-slate-500">Contract Subtotal</div>
                <div className="mt-1 font-semibold tabular-nums">
                  {formatCurrency(summary.totals.contractSubtotalAmount, summary.currency)}
                </div>
              </div>
              <div className="rounded-md border bg-slate-50 p-3">
                <div className="text-xs text-slate-500">Actual Statutory VAT</div>
                <div className="mt-1 font-semibold tabular-nums">
                  {formatCurrency(summary.totals.actualTaxAmount, summary.currency)}
                </div>
              </div>
              <div className="rounded-md border bg-amber-50/70 p-3">
                <div className="text-xs text-amber-800">Simulated Charge (Not Tax)</div>
                <div className="mt-1 font-semibold tabular-nums text-amber-900">
                  {formatCurrency(summary.totals.simulatedVatAmount, summary.currency)}
                </div>
              </div>
              <div className="rounded-md border bg-slate-50 p-3">
                <div className="text-xs text-slate-500">Gross Billing Total</div>
                <div className="mt-1 font-semibold tabular-nums">
                  {formatCurrency(summary.totals.grossTotalAmount, summary.currency)}
                </div>
              </div>
            </div>
            {summary.disclosure && (
              <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{summary.disclosure}</span>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Invoice & Payment Status Summaries */}
      <section className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Receipt className="h-4 w-4 text-slate-600" />
              Invoice Status Summary
            </CardTitle>
            <CardDescription>Live PostgreSQL &amp; Zoho Books synchronized invoices</CardDescription>
          </CardHeader>
          <CardContent>
            {overview.invoiceStatusSummary.length === 0 ? (
              <p className="text-sm text-slate-500">No invoices synced yet.</p>
            ) : (
              <div className="space-y-2">
                {overview.invoiceStatusSummary.map((row) => (
                  <div
                    key={row.status}
                    className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <StatusBadge status={row.status} />
                      <span className="text-xs text-slate-500">
                        {row.count} invoice{row.count === 1 ? '' : 's'}
                      </span>
                    </div>
                    <span className="font-medium tabular-nums">
                      {formatCurrency(row.amount, currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Wallet className="h-4 w-4 text-slate-600" />
              Payment Status Summary
            </CardTitle>
            <CardDescription>Customer payments and invoice allocation states</CardDescription>
          </CardHeader>
          <CardContent>
            {overview.paymentStatusSummary.length === 0 ? (
              <p className="text-sm text-slate-500">No customer payments recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {overview.paymentStatusSummary.map((row) => (
                  <div
                    key={row.status}
                    className="flex items-center justify-between rounded-md border px-3 py-2 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <StatusBadge status={row.status} />
                      <span className="text-xs text-slate-500">
                        {row.count} payment{row.count === 1 ? '' : 's'}
                      </span>
                    </div>
                    <span className="font-medium tabular-nums">
                      {formatCurrency(row.amount, currency)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </section>

      {/* Deals Overview Preview */}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">Synchronized Deals</CardTitle>
            <CardDescription>Click a deal to inspect milestones, invoices, payments &amp; logs</CardDescription>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('collections')}>
              Collections Aging
            </Button>
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('deals')}>
              View All Deals
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {overview.deals.length === 0 ? (
            <p className="text-sm text-slate-500">No CRM deals have been synced yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-4">Deal &amp; Customer</th>
                    <th className="py-2 pr-4 text-right">SO Total</th>
                    <th className="py-2 pr-4 text-right">Invoiced</th>
                    <th className="py-2 pr-4 text-right">Collected</th>
                    <th className="py-2 pr-4 text-right">Outstanding</th>
                    <th className="py-2 pr-4">Next Due</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {overview.deals.map((deal) => (
                    <tr
                      key={deal.crmDealId}
                      className="cursor-pointer hover:bg-slate-50"
                      onClick={() => onSelectDeal(deal.crmDealId)}
                    >
                      <td className="py-3 pr-4">
                        <div className="font-medium text-slate-900">{deal.title}</div>
                        <div className="text-xs text-slate-500">
                          {deal.customerName} · Deal {deal.crmDealId}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right font-medium tabular-nums">
                        {formatCurrency(deal.salesOrderTotal, deal.currency)}
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums">
                        <div>{formatCurrency(deal.totalInvoiced, deal.currency)}</div>
                        <div className="text-xs text-slate-500">
                          {formatPercent(deal.invoicedPercentage)}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums">
                        <div>{formatCurrency(deal.totalCollected, deal.currency)}</div>
                        <div className="text-xs text-slate-500">
                          {formatPercent(deal.collectedPercentage)}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right font-medium tabular-nums">
                        {formatCurrency(deal.unpaidInvoicedAmount, deal.currency)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-slate-600">
                        {formatShortDate(deal.nextDueDate)}
                      </td>
                      <td className="py-3">
                        <StatusBadge status={deal.integrationStatus} />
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
