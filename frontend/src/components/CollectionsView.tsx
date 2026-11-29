import { Fragment, useState } from 'react';
import { ChevronDown, ChevronRight, Info } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import type { CollectionsAgingReport } from '@/lib/api';
import { formatCurrency, formatShortDate } from '@/lib/format';

interface CollectionsViewProps {
  aging: CollectionsAgingReport | null;
  loading: boolean;
  error: string | null;
  onSelectDeal: (crmDealId: string) => void;
}

export function CollectionsView({
  aging,
  loading,
  error,
  onSelectDeal,
}: CollectionsViewProps) {
  const [expandedCustomerId, setExpandedCustomerId] = useState<string | null>(null);

  if (loading && !aging) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Collections Aging</CardTitle>
          <CardDescription>Computing customer-wise aging from unpaid invoice balances...</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (error && !aging) {
    return (
      <Card className="border-red-200 bg-red-50">
        <CardHeader>
          <CardTitle className="text-red-900">Unable to load collections aging</CardTitle>
          <CardDescription className="text-red-700">{error}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (!aging) return null;

  const currency = aging.currency || 'AED';
  const buckets = [
    { label: 'Total Outstanding', value: aging.totals.totalOutstanding, bold: true },
    {
      label: 'Total Overdue',
      value: aging.totals.totalOverdue,
      danger: Number(aging.totals.totalOverdue) > 0,
    },
    { label: 'Current', value: aging.totals.current },
    { label: '1–30 Days', value: aging.totals.days1To30 },
    { label: '31–60 Days', value: aging.totals.days31To60 },
    { label: '61–90 Days', value: aging.totals.days61To90 },
    { label: '90+ Days', value: aging.totals.days90Plus },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2 rounded-md border border-slate-200 bg-white p-3 text-xs text-slate-600 shadow-sm">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-slate-500" />
        <span>
          Aging as of <strong>{aging.asOfDate}</strong> (UTC). All buckets reflect{' '}
          <strong>unpaid invoice balances</strong> (`balanceDue`), excluding voided, deleted, and
          fully settled invoices — never original invoice totals.
        </span>
      </div>

      {/* Summary Aging Strip */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {buckets.map((b) => (
          <Card key={b.label} className={b.danger ? 'border-red-200' : ''}>
            <CardHeader className="p-4 pb-1">
              <CardDescription className="text-xs">{b.label}</CardDescription>
            </CardHeader>
            <CardContent className="p-4 pt-0">
              <div
                className={`text-lg font-semibold tabular-nums ${
                  b.danger ? 'text-red-700' : b.bold ? 'text-slate-900' : 'text-slate-800'
                }`}
              >
                {formatCurrency(b.value, currency)}
              </div>
            </CardContent>
          </Card>
        ))}
      </section>

      {/* Customer-wise Aging Table */}
      <Card>
        <CardHeader>
          <CardTitle>Customer-Wise Outstanding Aging</CardTitle>
          <CardDescription>
            Click any customer row to inspect invoice-level unpaid balances &amp; due dates
          </CardDescription>
        </CardHeader>
        <CardContent>
          {aging.customers.length === 0 ? (
            <div className="rounded-md border border-dashed p-8 text-center text-sm text-slate-500">
              No customers have open receivable balances.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-4">Customer &amp; Related Deals</th>
                    <th className="py-2 pr-4">Oldest Unpaid Invoice</th>
                    <th className="py-2 pr-4 text-right">Current</th>
                    <th className="py-2 pr-4 text-right">1–30 d</th>
                    <th className="py-2 pr-4 text-right">31–60 d</th>
                    <th className="py-2 pr-4 text-right">61–90 d</th>
                    <th className="py-2 pr-4 text-right">90+ d</th>
                    <th className="py-2 pr-4 text-right">Total Overdue</th>
                    <th className="py-2 text-right">Total Outstanding</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {aging.customers.map((cust) => {
                    const isExpanded = expandedCustomerId === cust.customerId;
                    return (
                      <Fragment key={cust.customerId}>
                        <tr
                          className="cursor-pointer hover:bg-slate-50"
                          onClick={() =>
                            setExpandedCustomerId(isExpanded ? null : cust.customerId)
                          }
                        >
                          <td className="py-3 pr-4">
                            <div className="flex items-center gap-1.5 font-medium text-slate-900">
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-slate-400" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-slate-400" />
                              )}
                              <span>{cust.customerName}</span>
                              <StatusBadge status={cust.collectionStatus} />
                            </div>
                            <div className="pl-5 text-xs text-slate-500">
                              {cust.openInvoiceCount} open · {cust.overdueInvoiceCount} overdue
                            </div>
                            {cust.relatedDeals.length > 0 && (
                              <div className="mt-1 flex flex-wrap gap-1.5 pl-5">
                                {cust.relatedDeals.map((d) => (
                                  <button
                                    key={d.crmDealId}
                                    type="button"
                                    className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-700 hover:border-slate-400 hover:bg-slate-100"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onSelectDeal(d.crmDealId);
                                    }}
                                  >
                                    {d.dealTitle}
                                    {d.zohoSalesOrderNumber ? ` (${d.zohoSalesOrderNumber})` : ''}
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-xs">
                            {cust.oldestUnpaidInvoice ? (
                              <div>
                                <div className="font-medium text-slate-900">
                                  {cust.oldestUnpaidInvoice.zohoInvoiceNumber ??
                                    cust.oldestUnpaidInvoice.invoiceId}
                                </div>
                                <div className="text-slate-500">
                                  {cust.oldestUnpaidInvoice.daysPastDue > 0
                                    ? `${cust.oldestUnpaidInvoice.daysPastDue}d overdue`
                                    : `Due ${formatShortDate(cust.oldestUnpaidInvoice.dueDate)}`}{' '}
                                  · {formatCurrency(cust.oldestUnpaidInvoice.unpaidBalance, cust.currency)}
                                </div>
                              </div>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="py-3 pr-4 text-right tabular-nums">
                            {formatCurrency(cust.current, cust.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right tabular-nums">
                            {formatCurrency(cust.days1To30, cust.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right tabular-nums">
                            {formatCurrency(cust.days31To60, cust.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right tabular-nums">
                            {formatCurrency(cust.days61To90, cust.currency)}
                          </td>
                          <td className="py-3 pr-4 text-right tabular-nums">
                            {formatCurrency(cust.days90Plus, cust.currency)}
                          </td>
                          <td
                            className={`py-3 pr-4 text-right font-medium tabular-nums ${
                              Number(cust.totalOverdue) > 0 ? 'text-red-700' : 'text-slate-600'
                            }`}
                          >
                            {formatCurrency(cust.totalOverdue, cust.currency)}
                          </td>
                          <td className="py-3 text-right font-semibold tabular-nums">
                            {formatCurrency(cust.totalOutstanding, cust.currency)}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/70">
                            <td colSpan={9} className="px-6 py-4">
                              {cust.invoices.length === 0 ? (
                                <p className="text-xs text-slate-500">
                                  No unpaid open invoices for this customer.
                                </p>
                              ) : (
                                <table className="w-full text-left text-xs">
                                  <thead>
                                    <tr className="border-b text-slate-500">
                                      <th className="py-1.5 pr-3">Invoice</th>
                                      <th className="py-1.5 pr-3">Sales Order</th>
                                      <th className="py-1.5 pr-3">Deal</th>
                                      <th className="py-1.5 pr-3">Due Date</th>
                                      <th className="py-1.5 pr-3">Days Past Due</th>
                                      <th className="py-1.5 pr-3">Status</th>
                                      <th className="py-1.5 pr-3 text-right">Invoice Amt</th>
                                      <th className="py-1.5 pr-3 text-right">Collected</th>
                                      <th className="py-1.5 text-right">Outstanding</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y">
                                    {cust.invoices.map((inv) => (
                                      <tr key={inv.invoiceId}>
                                        <td className="py-2 pr-3 font-medium">
                                          {inv.zohoInvoiceNumber ?? inv.zohoInvoiceId ?? inv.invoiceId}
                                        </td>
                                        <td className="py-2 pr-3 font-mono text-slate-600">
                                          {inv.zohoSalesOrderNumber ?? inv.zohoSalesOrderId ?? '—'}
                                        </td>
                                        <td className="py-2 pr-3">
                                          <button
                                            type="button"
                                            className="text-left text-slate-800 underline decoration-slate-300 hover:decoration-slate-800"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              onSelectDeal(inv.crmDealId);
                                            }}
                                          >
                                            {inv.dealTitle} ({inv.crmDealId})
                                          </button>
                                        </td>
                                        <td className="py-2 pr-3">{formatShortDate(inv.dueDate)}</td>
                                        <td className="py-2 pr-3 tabular-nums">
                                          {inv.daysPastDue === 0 ? 'Current' : `${inv.daysPastDue}d`}
                                        </td>
                                        <td className="py-2 pr-3">
                                          <StatusBadge status={inv.status} />
                                        </td>
                                        <td className="py-2 pr-3 text-right tabular-nums text-slate-500">
                                          {formatCurrency(inv.originalAmount, cust.currency)}
                                        </td>
                                        <td className="py-2 pr-3 text-right tabular-nums text-emerald-700">
                                          {formatCurrency(inv.collectedAmount, cust.currency)}
                                        </td>
                                        <td className="py-2 text-right font-semibold tabular-nums">
                                          {formatCurrency(inv.unpaidBalance, cust.currency)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              )}
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
