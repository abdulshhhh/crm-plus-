import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../backend/src/app';

describe('Backend API foundation', () => {
  const app = createApp();

  it('returns 200 OK from GET /health', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'complyance-backend',
    });
    expect(typeof response.body.uptimeSeconds).toBe('number');
    expect(typeof response.body.timestamp).toBe('string');
  });

  it('returns 404 JSON payload for unknown routes', async () => {
    const response = await request(app).get('/non-existent-route');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route not found: GET /non-existent-route',
      },
    });
  });
});
