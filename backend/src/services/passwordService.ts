import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

const options = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, options);
}

// Reject corrupt or excessive PHC parameters before invoking native code.
// Valid encodings use unpadded base64. Operational errors from verify must propagate.
function usable(hash: string): boolean {
  if (hash.length > 512) return false;
  const match = /^\$argon2id\$v=19\$m=([1-9]\d*),t=([1-9]\d*),p=([1-9]\d*)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(hash);
  if (!match) return false;
  const [, memory, time, lanes, salt, digest] = match;
  if (+lanes > 16 || +memory < 8 * +lanes || +memory > 262144 || +time > 10) return false;
  return [salt, digest].every((value, i) => {
    const bytes = Buffer.from(value, 'base64');
    return bytes.length >= (i === 0 ? 8 : 4) && bytes.toString('base64').replace(/=+$/, '') === value;
  });
}

let dummy: Promise<string> | undefined;

export async function verifyPassword(password: string, passwordHash: string | null): Promise<boolean> {
  if (passwordHash && usable(passwordHash)) return argon2.verify(passwordHash, password);
  // Missing, ambiguous, disabled and malformed credentials still pay one verification.
  dummy ??= hashPassword(randomBytes(32).toString('hex')).catch(error => {
    dummy = undefined;
    throw error;
  });
  await argon2.verify(await dummy, password);
  return false;
}
