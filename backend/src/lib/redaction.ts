export const REDACTED_VALUE = '[REDACTED]';

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'cookie',
  'set-cookie',
  'zoho-oauthtoken',
]);

const SENSITIVE_KEY_PATTERN =
  /^(authorization|access_?token|refresh_?token|id_?token|oauth_?token|client_?secret|webhook_?secret|api_?key|secret|password|passwd|private_?key|access_?token_?ciphertext|refresh_?token_?ciphertext|code|auth_?code|authorization_?code)$/i;

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/-/g, '_');
  return SENSITIVE_KEY_PATTERN.test(normalized);
}

/**
 * Scrubs inline bearer tokens, Zoho OAuth headers, URL credentials,
 * and secret query/form parameters from arbitrary strings.
 */
export function redactSensitiveString(input: string): string {
  return input
    .replace(/\b(Bearer|Zoho-oauthtoken|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED_VALUE}`)
    .replace(
      /\b(access_token|refresh_token|client_secret|webhook_secret|api_key|password|authorization_code|auth_code|code)=([^&\s"']+)/gi,
      `$1=${REDACTED_VALUE}`
    )
    .replace(/(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi, `$1${REDACTED_VALUE}:${REDACTED_VALUE}@`);
}

/**
 * Redacts Authorization and credential-bearing HTTP headers case-insensitively.
 */
export function redactHeaders(
  headers: Record<string, unknown> | null | undefined
): Record<string, unknown> | undefined {
  if (!headers) {
    return undefined;
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) || isSensitiveKey(key)) {
      sanitized[key] = REDACTED_VALUE;
    } else if (typeof value === 'string') {
      sanitized[key] = redactSensitiveString(value);
    } else {
      sanitized[key] = value;
    }
  }
  return sanitized;
}

/**
 * Recursively redacts sensitive credentials from request/response JSON payloads.
 */
export function redactSensitiveData<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return redactSensitiveString(value) as T;
  }

  if (typeof value !== 'object') {
    return value;
  }

  if (value instanceof Date) {
    return value;
  }

  if (seen.has(value as object)) {
    return '[Circular]' as T;
  }
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, seen)) as T;
  }

  const output: Record<string, unknown> = {};
  for (const [key, nestedValue] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveKey(key)) {
      output[key] = REDACTED_VALUE;
    } else {
      output[key] = redactSensitiveData(nestedValue, seen);
    }
  }

  return output as T;
}

/**
 * Redacts raw OAuth tokens, secrets, and credentials from error messages.
 */
export function redactErrorMessage(errorOrMessage: Error | string | null | undefined): string | undefined {
  if (!errorOrMessage) {
    return undefined;
  }
  const message = errorOrMessage instanceof Error ? errorOrMessage.message : errorOrMessage;
  return redactSensitiveString(message);
}

export interface ApiLogInput {
  requestHeaders?: Record<string, unknown> | null;
  requestBody?: unknown;
  responseBody?: unknown;
  errorMessage?: Error | string | null;
}

export interface SanitizedApiLogPayload {
  requestHeaders?: Record<string, unknown>;
  requestBody?: unknown;
  responseBody?: unknown;
  errorMessage?: string;
}

/**
 * Sanitizes outbound API log fields prior to persisting to ApiLog.
 */
export function sanitizeApiLogEntry(entry: ApiLogInput): SanitizedApiLogPayload {
  return {
    requestHeaders: redactHeaders(entry.requestHeaders),
    requestBody: redactSensitiveData(entry.requestBody),
    responseBody: redactSensitiveData(entry.responseBody),
    errorMessage: redactErrorMessage(entry.errorMessage),
  };
}
