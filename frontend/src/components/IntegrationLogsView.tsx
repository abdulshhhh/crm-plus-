import { Fragment, useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, KeyRound, Lock, RefreshCw, RotateCcw, Search } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StatusBadge } from '@/components/StatusBadge';
import {
  fetchApiLogs,
  fetchIntegrationEvents,
  retryIntegrationEvent,
  type ApiLogDto,
  type IntegrationEventDto,
} from '@/lib/api';
import { formatDateTime } from '@/lib/format';

interface IntegrationLogsViewProps {
  operatorApiKey: string;
  onSetOperatorApiKey: (value: string) => void;
  onEventRetried: () => void;
}

export function IntegrationLogsView({
  operatorApiKey,
  onSetOperatorApiKey,
  onEventRetried,
}: IntegrationLogsViewProps) {
  // ApiLog filters & pagination
  const [provider, setProvider] = useState<'ALL' | 'CRM' | 'ZOHO_BOOKS'>('ALL');
  const [status, setStatus] = useState<'ALL' | 'SUCCESS' | 'FAILED'>('ALL');
  const [dealFilter, setDealFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [logs, setLogs] = useState<ApiLogDto[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState<string | null>(null);
  const [expandedLogId, setExpandedLogId] = useState<string | null>(null);

  // Integration Events list & manual retry
  const [eventStatusFilter, setEventStatusFilter] = useState('ALL');
  const [events, setEvents] = useState<IntegrationEventDto[]>([]);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [eventsError, setEventsError] = useState<string | null>(null);
  const [retryingEventId, setRetryingEventId] = useState<string | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<{
    type: 'ok' | 'error';
    message: string;
  } | null>(null);
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [draftKey, setDraftKey] = useState('');

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    setLogsError(null);
    try {
      const res = await fetchApiLogs({
        page,
        pageSize,
        provider,
        status,
        deal: dealFilter,
        search: appliedSearch,
      });
      setLogs(res.items);
      setTotalItems(res.pagination.totalItems);
      setTotalPages(res.pagination.totalPages);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Unable to fetch API logs');
    } finally {
      setLogsLoading(false);
    }
  }, [page, pageSize, provider, status, dealFilter, appliedSearch]);

  const loadEvents = useCallback(async () => {
    setEventsLoading(true);
    setEventsError(null);
    try {
      const res = await fetchIntegrationEvents({
        page: 1,
        pageSize: 20,
        status: eventStatusFilter,
      });
      setEvents(res.items);
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : 'Unable to fetch integration events');
    } finally {
      setEventsLoading(false);
    }
  }, [eventStatusFilter]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    void loadEvents();
  }, [loadEvents]);

  const handleRetry = async (eventId: string) => {
    if (!operatorApiKey.trim()) {
      setShowKeyInput(true);
      setRetryFeedback({
        type: 'error',
        message: 'Enter your operator API key below to authorize event retry.',
      });
      return;
    }

    setRetryingEventId(eventId);
    setRetryFeedback(null);
    try {
      const result = await retryIntegrationEvent(eventId, operatorApiKey);
      setRetryFeedback({
        type: 'ok',
        message: `Retried event ${eventId} -> ${result.outcome} (correlationId: ${result.correlationId})`,
      });
      await Promise.all([loadEvents(), loadLogs()]);
      onEventRetried();
    } catch (err) {
      setRetryFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Retry request rejected',
      });
    } finally {
      setRetryingEventId(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Integration Events + Authorized Manual Retry */}
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>Integration Events &amp; Manual Retry</CardTitle>
              <CardDescription>
                Inbound webhook events with duplicate/stale protection and backend-authorized retry
                for eligible FAILED events
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Filter integration events by status"
                value={eventStatusFilter}
                onChange={(e) => setEventStatusFilter(e.target.value)}
                className="h-9 rounded-md border border-input bg-background px-3 text-sm"
              >
                <option value="ALL">All Event Statuses</option>
                <option value="FAILED">FAILED</option>
                <option value="PROCESSED">PROCESSED</option>
                <option value="IGNORED">IGNORED</option>
                <option value="PROCESSING">PROCESSING</option>
                <option value="RECEIVED">RECEIVED</option>
              </select>

              {operatorApiKey ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onSetOperatorApiKey('');
                    setDraftKey('');
                  }}
                >
                  <Lock className="h-3.5 w-3.5" />
                  Clear Operator Key
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowKeyInput((prev) => !prev)}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  Authorize Retry
                </Button>
              )}
            </div>
          </div>

          {(showKeyInput || Boolean(retryFeedback)) && (
            <div className="space-y-2">
              {showKeyInput && !operatorApiKey && (
                <form
                  className="flex flex-wrap items-center gap-2 rounded-md border bg-slate-50 p-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!draftKey.trim()) return;
                    onSetOperatorApiKey(draftKey.trim());
                    setDraftKey('');
                    setShowKeyInput(false);
                    setRetryFeedback(null);
                  }}
                >
                  <input
                    type="password"
                    value={draftKey}
                    onChange={(e) => setDraftKey(e.target.value)}
                    placeholder="Enter operator API key (kept in memory only)"
                    className="h-9 min-w-[260px] flex-1 rounded-md border border-input bg-white px-3 text-sm"
                  />
                  <Button type="submit" size="sm">
                    Unlock Session
                  </Button>
                </form>
              )}

              {retryFeedback && (
                <div
                  className={`rounded-md border px-3 py-2 text-xs ${
                    retryFeedback.type === 'ok'
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-red-200 bg-red-50 text-red-900'
                  }`}
                >
                  {retryFeedback.message}
                </div>
              )}
            </div>
          )}
        </CardHeader>

        <CardContent>
          {eventsLoading && events.length === 0 ? (
            <p className="text-sm text-slate-500">Loading integration events...</p>
          ) : eventsError ? (
            <p className="text-sm text-red-700">{eventsError}</p>
          ) : events.length === 0 ? (
            <div className="rounded-md border border-dashed p-6 text-center text-sm text-slate-500">
              No webhook integration events recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Received</th>
                    <th className="py-2 pr-3">Event Type</th>
                    <th className="py-2 pr-3">Correlation ID</th>
                    <th className="py-2 pr-3">Attempts</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Sanitized Error</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {events.map((evt) => (
                    <tr key={evt.id}>
                      <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-slate-600">
                        {formatDateTime(evt.receivedAt)}
                      </td>
                      <td className="py-2.5 pr-3">
                        <div className="font-medium text-slate-900">{evt.eventType}</div>
                        <div className="text-xs text-slate-500">{evt.idempotencyKey}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">
                        {evt.correlationId ?? '—'}
                      </td>
                      <td className="py-2.5 pr-3 tabular-nums text-xs">
                        {evt.attempts} / {evt.maxAttempts}
                      </td>
                      <td className="py-2.5 pr-3">
                        <StatusBadge status={evt.status} />
                      </td>
                      <td className="max-w-xs truncate py-2.5 pr-3 text-xs text-slate-600">
                        {evt.lastError ?? '—'}
                      </td>
                      <td className="py-2.5 text-right">
                        {evt.retryable ? (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={retryingEventId === evt.id}
                            onClick={() => void handleRetry(evt.id)}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {retryingEventId === evt.id ? 'Retrying...' : 'Retry'}
                          </Button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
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

      {/* ApiLog Table (Paginated, Filtered, Expandable Sanitized Payload Inspector) */}
      <Card>
        <CardHeader className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>API Call Logs</CardTitle>
              <CardDescription>
                Every Zoho CRM &amp; Zoho Books request with redacted headers/payloads, timings, and
                correlation IDs
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => void loadLogs()} disabled={logsLoading}>
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </Button>
          </div>

          <form
            className="grid gap-3 md:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setAppliedSearch(searchInput);
            }}
          >
            <div className="relative md:col-span-2">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search endpoint, correlation ID, error, method..."
                className="h-9 w-full rounded-md border border-input bg-background pl-9 pr-3 text-sm"
              />
            </div>

            <input
              type="text"
              value={dealFilter}
              onChange={(e) => {
                setPage(1);
                setDealFilter(e.target.value);
              }}
              placeholder="Filter Deal ID (e.g. 8626...)"
              className="h-9 rounded-md border border-input bg-background px-3 text-sm"
            />

            <div className="flex gap-2">
              <select
                aria-label="Filter logs by provider"
                value={provider}
                onChange={(e) => {
                  setPage(1);
                  setProvider(e.target.value as 'ALL' | 'CRM' | 'ZOHO_BOOKS');
                }}
                className="h-9 flex-1 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="ALL">All Providers</option>
                <option value="CRM">CRM</option>
                <option value="ZOHO_BOOKS">ZOHO_BOOKS</option>
              </select>

              <select
                aria-label="Filter logs by status"
                value={status}
                onChange={(e) => {
                  setPage(1);
                  setStatus(e.target.value as 'ALL' | 'SUCCESS' | 'FAILED');
                }}
                className="h-9 flex-1 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="ALL">All Status</option>
                <option value="SUCCESS">Success</option>
                <option value="FAILED">Failed</option>
              </select>
            </div>
          </form>
        </CardHeader>

        <CardContent className="space-y-4">
          {logsLoading && logs.length === 0 ? (
            <p className="text-sm text-slate-500">Loading API logs...</p>
          ) : logsError ? (
            <div className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800">
              {logsError}
            </div>
          ) : logs.length === 0 ? (
            <div className="rounded-md border border-dashed p-8 text-center text-sm text-slate-500">
              No API log entries match the selected filters.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Timestamp</th>
                    <th className="py-2 pr-3">Provider</th>
                    <th className="py-2 pr-3">Method &amp; Endpoint</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Duration</th>
                    <th className="py-2 pr-3 text-right">Retries</th>
                    <th className="py-2 pr-3">Deal ID</th>
                    <th className="py-2">Correlation ID</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {logs.map((log) => {
                    const isExpanded = expandedLogId === log.id;
                    return (
                      <Fragment key={log.id}>
                        <tr
                          className="cursor-pointer hover:bg-slate-50"
                          onClick={() => setExpandedLogId(isExpanded ? null : log.id)}
                        >
                          <td className="whitespace-nowrap py-2.5 pr-3 text-xs text-slate-600">
                            <div className="flex items-center gap-1">
                              {isExpanded ? (
                                <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                              )}
                              {formatDateTime(log.createdAt)}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3">
                            <Badge variant="outline">{log.provider}</Badge>
                          </td>
                          <td className="max-w-md truncate py-2.5 pr-3 font-mono text-xs text-slate-800">
                            <span className="mr-1.5 font-semibold">{log.method}</span>
                            {log.endpoint}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-1.5">
                              <StatusBadge status={log.isSuccess ? 'SUCCESS' : 'FAILED'} />
                              <span className="font-mono text-xs text-slate-600">
                                {log.responseStatus ?? 'ERR'}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-right tabular-nums text-xs text-slate-700">
                            {log.durationMs}ms
                          </td>
                          <td className="py-2.5 pr-3 text-right tabular-nums text-xs text-slate-700">
                            {log.retryCount}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-xs text-slate-600">
                            {log.crmDealId ?? log.dealId ?? '—'}
                          </td>
                          <td className="max-w-[140px] truncate py-2.5 font-mono text-xs text-slate-600">
                            {log.correlationId}
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/80">
                            <td colSpan={8} className="p-4">
                              <div className="grid gap-3 text-xs md:grid-cols-2">
                                {log.errorMessage && (
                                  <div className="rounded-md border border-red-200 bg-red-50 p-3 text-red-900 md:col-span-2">
                                    <strong>Sanitized Error:</strong> {log.errorMessage}
                                  </div>
                                )}
                                <div className="rounded-md border bg-white p-3">
                                  <div className="mb-1 font-semibold text-slate-700">
                                    Request Headers &amp; Body (Redacted)
                                  </div>
                                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-slate-700">
                                    {JSON.stringify(
                                      {
                                        headers: log.requestHeaders,
                                        body: log.requestBody,
                                      },
                                      null,
                                      2
                                    )}
                                  </pre>
                                </div>
                                <div className="rounded-md border bg-white p-3">
                                  <div className="mb-1 font-semibold text-slate-700">
                                    Response Summary (Redacted)
                                  </div>
                                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] text-slate-700">
                                    {JSON.stringify(log.responseBody ?? null, null, 2)}
                                  </pre>
                                </div>
                              </div>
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

          {/* Pagination Footer */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs text-slate-600">
            <span>
              Page {page} of {totalPages} ({totalItems} total log{totalItems === 1 ? '' : 's'})
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1 || logsLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages || logsLoading}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
