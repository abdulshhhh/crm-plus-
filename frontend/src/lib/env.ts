const rawApiBaseUrl = import.meta.env.VITE_API_BASE_URL;

export const frontendEnv = {
  apiBaseUrl:
    rawApiBaseUrl === undefined
      ? 'http://localhost:4000'
      : rawApiBaseUrl === '/'
        ? ''
        : rawApiBaseUrl.replace(/\/+$/, ''),
} as const;
