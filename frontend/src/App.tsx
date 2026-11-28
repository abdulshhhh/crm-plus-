import { useEffect, useState } from 'react';
import { Activity, Layers, RefreshCw, Server } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { fetchBackendHealth, type HealthResponse } from '@/lib/api';
import { frontendEnv } from '@/lib/env';

type CheckState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; data: HealthResponse }
  | { status: 'error'; message: string };

export function App() {
  const [health, setHealth] = useState<CheckState>({ status: 'idle' });

  const checkHealth = async () => {
    setHealth({ status: 'loading' });
    try {
      const data = await fetchBackendHealth();
      setHealth({ status: 'ok', data });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to reach backend';
      setHealth({ status: 'error', message });
    }
  };

  useEffect(() => {
    void checkHealth();
  }, []);

  return (
    <main className="min-h-screen bg-slate-50 px-6 py-12">
      <div className="mx-auto max-w-4xl space-y-8">
        <header className="space-y-3">
          <div className="flex items-center gap-2">
            <Badge variant="secondary">Foundation</Badge>
            <Badge variant="outline">Modular Monolith</Badge>
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-slate-900">
            Complyance Integration Platform
          </h1>
          <p className="max-w-2xl text-sm text-slate-600">
            Foundational workspace for CRM-to-Zoho Books synchronization. Integration pipelines,
            OAuth connections, and worker queues will be enabled in upcoming tasks.
          </p>
        </header>

        <section className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2">
                  <Server className="h-4 w-4 text-slate-600" />
                  Backend API Health
                </CardTitle>
                {health.status === 'ok' && <Badge>Connected</Badge>}
                {health.status === 'error' && <Badge variant="destructive">Unreachable</Badge>}
                {health.status === 'loading' && <Badge variant="secondary">Checking</Badge>}
              </div>
              <CardDescription>
                Endpoint: <code>{frontendEnv.apiBaseUrl}/health</code>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {health.status === 'ok' && (
                <dl className="grid grid-cols-2 gap-2 text-sm">
                  <dt className="text-muted-foreground">Service</dt>
                  <dd className="font-medium">{health.data.service}</dd>
                  <dt className="text-muted-foreground">Environment</dt>
                  <dd className="font-medium">{health.data.environment}</dd>
                  <dt className="text-muted-foreground">Uptime</dt>
                  <dd className="font-medium">{health.data.uptimeSeconds}s</dd>
                </dl>
              )}

              {health.status === 'error' && (
                <p className="text-sm text-destructive">{health.message}</p>
              )}

              <Button
                variant="outline"
                size="sm"
                onClick={() => void checkHealth()}
                disabled={health.status === 'loading'}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Refresh Health Check
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-slate-600" />
                Platform Readiness
              </CardTitle>
              <CardDescription>Bootstrapped workspace modules</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-slate-700">
              <div className="flex items-center justify-between">
                <span>Frontend UI (Vite + Tailwind + shadcn/ui)</span>
                <Activity className="h-4 w-4 text-emerald-600" />
              </div>
              <div className="flex items-center justify-between">
                <span>Express TypeScript API</span>
                <span className="text-xs text-muted-foreground">Port 4000</span>
              </div>
              <div className="flex items-center justify-between">
                <span>PostgreSQL + Prisma ORM</span>
                <span className="text-xs text-muted-foreground">Schema ready</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Redis + BullMQ Worker Scaffold</span>
                <span className="text-xs text-muted-foreground">Pending tasks</span>
              </div>
            </CardContent>
          </Card>
        </section>
      </div>
    </main>
  );
}

export default App;
