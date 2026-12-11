import { createHash, randomBytes } from 'crypto';

/**
 * Private tenant-portal links (`/rent/<token>`). Only the SHA-256 of a token is
 * stored, so a database leak does not hand out working links; issuing a new
 * token replaces the hash and the old link stops working.
 */
export function generatePortalToken(): { token: string; hash: string } {
  const token = randomBytes(24).toString('base64url');
  return { token, hash: hashPortalToken(token) };
}

export function hashPortalToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Shape check before touching the database (32 base64url characters). */
export function isPortalTokenShape(token: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(token);
}
