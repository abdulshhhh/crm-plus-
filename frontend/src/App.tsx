import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Briefcase,
  Clock,
  FileSearch,
  LayoutDashboard,
  RefreshCw,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { CollectionsView } from '@/components/CollectionsView';
import { DealDetailView } from '@/components/DealDetailView';
import { DealsView } from '@/components/DealsView';
import { IntegrationLogsView } from '@/components/IntegrationLogsView';
import { OverviewView } from '@/components/OverviewView';
import {
  fetchBackendHealth,
  fetchFinanceOverview,
  fetchFinanceSummary,
  type FinanceOverviewResponse,
  type FinanceSummaryResponse,
  type HealthResponse,
} from '@/lib/api';

type ActiveRoute =
  | { tab: 'overview' }
  | { tab: 'deals' }
  | { tab: 'collections' }
  | { tab: 'logs' }
  | { tab: 'deal'; crmDealId: string };

function parseHashRoute(hash: string): ActiveRoute {
  const clean = hash.replace(/^#\/?/, '').trim();
  if (clean.startsWith('deal/')) {
    const id = decodeURIComponent(clean.slice('deal/'.length)).trim();
    if (id) return { tab: 'deal', crmDealId: id };
  }
  if (clean === 'deals') return { tab: 'deals' };
  if (clean === 'collections') return { tab: 'collections' };
  if (clean === 'logs') return { tab: 'logs' };
  return { tab: 'overview' };
}

function toHash(route: ActiveRoute): string {
  if (route.tab === 'deal') return `#deal/${encodeURIComponent(route.crmDealId)}`;
  return `#${route.tab}`;
}

export function App() {
  const [route, setRoute] = useState<ActiveRoute>(() =>
    typeof window !== 'undefined' ? parseHashRoute(window.location.hash) : { tab: 'overview' }
  );

  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [overview, setOverview] = useState<FinanceOverviewResponse | null>(null);
  const [summary, setSummary] = useState<FinanceSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Runtime-only operator API key in memory (never bundled or read from VITE_* env vars)
  const [operatorApiKey, setOperatorApiKey] = useState('');

  const navigate = useCallback((next: ActiveRoute) => {
    setRoute(next);
    if (typeof window !== 'undefined') {
      const targetHash = toHash(next);
      if (window.location.hash !== targetHash) {
        window.location.hash = targetHash;
      }
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setRoute(parseHashRoute(window.location.hash));
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const loadDashboardData = useCallback(async () => {
    setLoading(true);
    setError(null);
    setHealthError(null);

    const [healthRes, overviewRes, summaryRes] = await Promise.allSettled([
      fetchBackendHealth(),
      fetchFinanceOverview(),
      fetchFinanceSummary(),
    ]);

    if (healthRes.status === 'fulfilled') {
      setHealth(healthRes.value);
    } else {
      setHealthError(
        healthRes.reason instanceof Error ? healthRes.reason.message : 'Backend unreachable'
      );
    }

    if (overviewRes.status === 'fulfilled') {
      setOverview(overviewRes.value);
    } else {
      setError(
        overviewRes.reason instanceof Error
          ? overviewRes.reason.message
          : 'Unable to load dashboard overview'
      );
    }

    if (summaryRes.status === 'fulfilled') {
      setSummary(summaryRes.value);
    }

    setLoading(false);
  }, []);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const navItems: Array<{
    id: 'overview' | 'deals' | 'collections' | 'logs';
    label: string;
    icon: typeof LayoutDashboard;
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'deals', label: 'Deals', icon: Briefcase },
    { id: 'collections', label: 'Collections', icon: Clock },
    { id: 'logs', label: 'Integration Logs', icon: FileSearch },
  ];

  const activeNavTab = route.tab === 'deal' ? 'deals' : route.tab;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Application Bar */}
      <header className="border-b bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                Complyance Integration Platform
              </h1>
              {health ? (
                <Badge className="border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-50">
                  <Activity className="mr-1 h-3 w-3" />
                  API Online
                </Badge>
              ) : healthError ? (
                <Badge variant="destructive">API Offline</Badge>
              ) : (
                <Badge variant="secondary">Connecting</Badge>
              )}
              {overview && <Badge variant="outline">{overview.configuredTaxMode}</Badge>}
            </div>
            <p className="text-xs text-slate-500">
              Zoho CRM ↔ Zoho Books Revenue, Milestone Billing, Collections Aging &amp; Audit Console
            </p>
          </div>

          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadDashboardData()}
            disabled={loading}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Data
          </Button>
        </div>

        {/* Navigation Tabs */}
        <nav
          aria-label="Primary dashboard navigation"
          className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-4 sm:px-6"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeNavTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => navigate({ tab: item.id })}
                className={`inline-flex items-center gap-2 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'border-slate-900 text-slate-900'
                    : 'border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900'
                }`}
              >
                <Icon className="h-4 w-4" />
                {item.label}
              </button>
            );
          })}
        </nav>
      </header>

      {/* Main Content Workspace */}
      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {route.tab === 'overview' && (
          <OverviewView
            overview={overview}
            summary={summary}
            loading={loading}
            error={error}
            operatorApiKey={operatorApiKey}
            onSetOperatorApiKey={setOperatorApiKey}
            onDataUpdated={() => void loadDashboardData()}
            onSelectDeal={(crmDealId) => navigate({ tab: 'deal', crmDealId })}
            onNavigateTab={(tab) => navigate({ tab })}
          />
        )}

        {route.tab === 'deals' && (
          <DealsView
            deals={overview?.deals ?? []}
            loading={loading}
            error={error}
            onSelectDeal={(crmDealId) => navigate({ tab: 'deal', crmDealId })}
          />
        )}

        {route.tab === 'collections' && (
          <CollectionsView
            aging={overview?.collectionsAging ?? null}
            loading={loading}
            error={error}
            onSelectDeal={(crmDealId) => navigate({ tab: 'deal', crmDealId })}
          />
        )}

        {route.tab === 'logs' && (
          <IntegrationLogsView
            operatorApiKey={operatorApiKey}
            onSetOperatorApiKey={setOperatorApiKey}
            onEventRetried={() => void loadDashboardData()}
          />
        )}

        {route.tab === 'deal' && (
          <DealDetailView
            crmDealId={route.crmDealId}
            operatorApiKey={operatorApiKey}
            onSetOperatorApiKey={setOperatorApiKey}
            onBack={() => navigate({ tab: 'deals' })}
            onDataUpdated={() => void loadDashboardData()}
          />
        )}
      </main>
    </div>
  );
}

export default App;
