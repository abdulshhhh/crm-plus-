import { frontendEnv } from './env';

export interface HealthResponse {
  status: string;
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export async function fetchBackendHealth(): Promise<HealthResponse> {
  const response = await fetch(`${frontendEnv.apiBaseUrl}/health`);

  if (!response.ok) {
    throw new Error(`Health check failed with status ${response.status}`);
  }

  return (await response.json()) as HealthResponse;
}
