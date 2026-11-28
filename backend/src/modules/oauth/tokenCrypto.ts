import crypto from 'node:crypto';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;

/**
 * Parses a 32-byte encryption key from 64-character hex or base64 encoding.
 * Fails explicitly when missing or malformed; never falls back to a default key.
 */
export function parseEncryptionKey(rawKey: string | undefined): Buffer {
  if (!rawKey || rawKey.trim() === '') {
    throw new AppError(
      'OAUTH_ENCRYPTION_KEY is not configured',
      503,
      'OAUTH_ENCRYPTION_NOT_CONFIGURED'
    );
  }

  const trimmed = rawKey.trim();
  const keyBuffer = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, 'hex')
    : Buffer.from(trimmed, 'base64');

  if (keyBuffer.length !== KEY_LENGTH_BYTES) {
    throw new AppError(
      'OAUTH_ENCRYPTION_KEY must decode to exactly 32 bytes (64 hex chars or 32-byte base64)',
      503,
      'OAUTH_ENCRYPTION_INVALID_KEY'
    );
  }

  return keyBuffer;
}

/**
 * Encrypts an OAuth token with AES-256-GCM using a unique random 96-bit IV per call.
 * Output format: `<keyVersion>:<ivBase64>:<authTagBase64>:<ciphertextBase64>`.
 */
export function encryptToken(
  plaintext: string,
  rawKey: string | undefined,
  keyVersion: string = env.OAUTH_ENCRYPTION_KEY_VERSION
): string {
  if (!plaintext) {
    throw new AppError('Token plaintext cannot be empty', 400, 'INVALID_TOKEN_PLAINTEXT');
  }

  const key = parseEncryptionKey(rawKey);
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [
    keyVersion,
    iv.toString('base64'),
    authTag.toString('base64'),
    encrypted.toString('base64'),
  ].join(':');
}

/**
 * Decrypts an AES-256-GCM token ciphertext produced by `encryptToken`.
 */
export function decryptToken(ciphertext: string, rawKey: string | undefined): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 4) {
    throw new AppError('Malformed encrypted token payload', 500, 'TOKEN_DECRYPTION_FAILED');
  }

  const [, ivB64, authTagB64, encryptedB64] = parts;
  const key = parseEncryptionKey(rawKey);

  try {
    const iv = Buffer.from(ivB64, 'base64');
    const authTag = Buffer.from(authTagB64, 'base64');
    const encrypted = Buffer.from(encryptedB64, 'base64');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    throw new AppError(
      'Failed to decrypt OAuth token with configured encryption key',
      500,
      'TOKEN_DECRYPTION_FAILED'
    );
  }
}
