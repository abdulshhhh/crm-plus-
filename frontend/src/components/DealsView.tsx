import { useMemo, useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import type { OverviewDealRow } from '@/lib/api';
import { formatCurrency, formatPercent, formatShortDate } from '@/lib/format';

interface DealsViewProps {
  deals: OverviewDealRow[];
  loading: boolean;
  error: string | null;
  onSelectDeal: (crmDealId: string) => void;
}

export function DealsView({ deals, loading, error, onSelectDeal }: DealsViewProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deals.filter((deal) => {
      if (statusFilter !== 'ALL' && deal.integrationStatus.toUpperCase() !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        deal.title.toLowerCase().includes(q) ||
        deal.customerName.toLowerCase().includes(q) ||
        deal.crmDealId.toLowerCase().includes(q) ||
        (deal.zohoSalesOrderNumber ?? '').toLowerCase().includes(q)
      );
    });
  }, [deals, search, statusFilter]);

  if (loading && deals.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Deals</CardTitle>
          <CardDescription>Loading CRM &amp; Books deal metrics...</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (error && deals.length === 0) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardHeader>
          <CardTitle className="text-red-900">Unable to load deals</CardTitle>
          <CardDescription className="text-red-700">{error}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>Deals</CardTitle>
            <CardDescription>
              CRM deal financials synchronized with Zoho Books Sales Orders, invoices &amp; collections
            </CardDescription>
          </div>
          <span className="text-xs text-slate-500">
            Showing {filtered.length} of {deals.length} deal{deals.length === 1 ? '' : 's'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by deal name, CRM ID, customer, or SO number..."
              className="h-9 w-full rounded-md border border-input bg-background pl-9 pr-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <select
            aria-label="Filter deals by integration status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-9 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="ALL">All Integration Statuses</option>
            <option value="SYNCED">SYNCED</option>
            <option value="PARTIAL">PARTIAL</option>
            <option value="PENDING">PENDING</option>
            <option value="FAILED">FAILED</option>
            <option value="ON_HOLD">ON_HOLD</option>
          </select>
        </div>
      </CardHeader>

      <CardContent>
        {filtered.length === 0 ? (
          <div className="rounded-md border border-dashed p-8 text-center text-sm text-slate-500">
            No deals match the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">Deal &amp; Customer</th>
                  <th className="py-2 pr-4 text-right">SO Total</th>
                  <th className="py-2 pr-4">Invoiced %</th>
                  <th className="py-2 pr-4">Collected %</th>
                  <th className="py-2 pr-4 text-right">Outstanding</th>
                  <th className="py-2 pr-4 text-right">Uninvoiced</th>
                  <th className="py-2 pr-4">Next Due</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.map((deal) => {
                  const invPct = Math.min(100, Math.max(0, Number(deal.invoicedPercentage) || 0));
                  const colPct = Math.min(100, Math.max(0, Number(deal.collectedPercentage) || 0));
                  return (
                    <tr key={deal.crmDealId} className="hover:bg-slate-50">
                      <td className="py-3 pr-4">
                        <div className="font-medium text-slate-900">{deal.title}</div>
                        <div className="text-xs text-slate-500">
                          {deal.customerName} · CRM {deal.crmDealId}
                          {deal.zohoSalesOrderNumber ? ` · ${deal.zohoSalesOrderNumber}` : ''}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right font-medium tabular-nums">
                        {formatCurrency(deal.salesOrderTotal, deal.currency)}
                      </td>
                      <td className="py-3 pr-4">
                        <div className="w-28 space-y-1">
                          <div className="flex justify-between text-xs tabular-nums">
                            <span>{formatPercent(deal.invoicedPercentage)}</span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                            <div
                              className="h-full bg-slate-800"
                              style={{ width: `${invPct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4">
                        <div className="w-28 space-y-1">
                          <div className="flex justify-between text-xs tabular-nums">
                            <span>{formatPercent(deal.collectedPercentage)}</span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                            <div
                              className="h-full bg-emerald-600"
                              style={{ width: `${colPct}%` }}
                            />
                          </div>
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right font-medium tabular-nums">
                        <div>{formatCurrency(deal.unpaidInvoicedAmount, deal.currency)}</div>
                        <div className="text-xs font-normal text-slate-500">
                          {deal.outstandingInvoiceCount} open invoice
                          {deal.outstandingInvoiceCount === 1 ? '' : 's'}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-right tabular-nums text-slate-600">
                        {formatCurrency(deal.uninvoicedAmount, deal.currency)}
                      </td>
                      <td className="py-3 pr-4 text-xs text-slate-600">
                        <div>{formatShortDate(deal.nextDueDate)}</div>
                        {Number(deal.overdueAmount) > 0 ? (
                          <div className="mt-0.5 font-medium text-red-700">
                            Overdue {formatCurrency(deal.overdueAmount, deal.currency)}
                          </div>
                        ) : (
                          <div className="mt-0.5 text-emerald-700">Current</div>
                        )}
                      </td>
                      <td className="py-3 pr-4">
                        <StatusBadge status={deal.integrationStatus} />
                      </td>
                      <td className="py-3 text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onSelectDeal(deal.crmDealId)}
                        >
                          Detail
                          <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
