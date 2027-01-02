import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { publicUser, type Account } from '../mappers/publicUser.js';
import { AuthError } from '../types/authError.js';
import { hashPassword, verifyPassword } from './passwordService.js';
import { validatePasswordChange, validateProfile } from '../utils/authValidation.js';
import { hashRefreshToken, newRefreshToken, refreshMs, signAccessToken, validRefreshFormat,
  verifyAccessToken } from './tokenService.js';

type Tx = Prisma.TransactionClient;
type Database = Pick<typeof prisma, '$transaction' | 'authSession' | 'user'>;
export type Principal = { id: string; sid: string };
const profileFields = { id: true, email: true, fullName: true, studentCode: true, role: true } as const;

async function database<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError('DATABASE_FAILURE');
  }
}

// All writers lock user before session.
export async function lockUser(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
}

async function lockActiveSession(tx: Tx, { id, sid }: Principal) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM auth_sessions
    WHERE id = ${sid}::uuid AND user_id = ${id}::uuid AND revoked_at IS NULL FOR UPDATE`;
  if (!rows.length) throw new AuthError('INVALID_TOKEN', 'SESSION_REVOKED');
}

async function issue(tx: Tx, user: Account, sessionId: string, previousId: string | null) {
  const token = newRefreshToken();
  const createdAt = new Date();
  await tx.refreshToken.create({ data: {
    sessionId, previousId, tokenHash: hashRefreshToken(token), createdAt,
    expiresAt: new Date(createdAt.getTime() + refreshMs),
  } });
  let access: string;
  try {
    access = await signAccessToken(user.id, sessionId);
  } catch (error) {
    throw error instanceof AuthError ? error : new AuthError('INTERNAL_ERROR');
  }
  return { token, body: { access_token: access, user: publicUser(user) } };
}

async function exchange(tx: Tx, tokenHash: string, logout: boolean) {
  const hint = await tx.refreshToken.findUnique({
    where: { tokenHash }, select: { sessionId: true, session: { select: { userId: true } } },
  });
  if (!hint) return null;
  const { sessionId, session: { userId } } = hint;
  await lockUser(tx, userId);
  await tx.$queryRaw`SELECT id FROM auth_sessions WHERE id = ${sessionId}::uuid FOR UPDATE`;
  const current = await tx.refreshToken.findUnique({
    where: { tokenHash }, include: { session: { include: { user: { select: profileFields } } } },
  });
  if (!current || current.sessionId !== sessionId || current.session.userId !== userId ||
      current.session.revokedAt) return null;
  const now = new Date();
  if (logout || current.usedAt) {
    // Return normally so the revocation commits before reporting reuse.
    await tx.authSession.update({ where: { id: sessionId }, data: { revokedAt: now } });
    return null;
  }
  if (current.expiresAt <= now) return null;
  const consumed = await tx.refreshToken.updateMany({
    where: { id: current.id, sessionId, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (consumed.count !== 1) throw new AuthError('INVALID_TOKEN');
  return issue(tx, current.session.user, sessionId, current.id);
}

export function createAuthSessions(db: Database = prisma) {
  function transaction<T>(work: (tx: Tx) => Promise<T>) {
    return database(() => db.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted }));
  }
  async function authenticate(accessToken: string) {
    const { sub, sid } = await verifyAccessToken(accessToken);
    const session = await database(() => db.authSession.findFirst({
      where: { id: sid, userId: sub },
      select: { revokedAt: true, user: { select: profileFields } },
    }));
    if (!session?.user || session.user.id !== sub) throw new AuthError('INVALID_TOKEN');
    if (session.revokedAt) throw new AuthError('INVALID_TOKEN', 'SESSION_REVOKED');
    const { id, email, role } = session.user;
    return { sid, identity: { id, email, role }, profile: publicUser(session.user) };
  }
  return {
    authenticate,
    async updateProfile(actor: Principal, input: unknown) {
      const fullName = validateProfile(input);
      return transaction(async tx => {
        await lockUser(tx, actor.id);
        await lockActiveSession(tx, actor);
        const updated = await tx.user.update({
          where: { id: actor.id }, data: { fullName }, select: profileFields,
        });
        return publicUser(updated);
      });
    },
    async changePassword(actor: Principal, input: unknown) {
      const { current, replacement } = validatePasswordChange(input);
      const before = await database(() => db.user.findUnique({
        where: { id: actor.id }, select: { passwordHash: true },
      }));
      if (!before) throw new AuthError('INVALID_TOKEN');
      if (!await verifyPassword(current, before.passwordHash)) throw new AuthError('INVALID_CURRENT_PASSWORD');
      if (current === replacement) throw new AuthError('PASSWORD_REUSE');
      // Keep both Argon2 operations outside the locked section.
      const passwordHash = await hashPassword(replacement);
      await transaction(async tx => {
        await lockUser(tx, actor.id);
        const latest = await tx.user.findUnique({
          where: { id: actor.id }, select: { passwordHash: true },
        });
        if (!latest || latest.passwordHash !== before.passwordHash) throw new AuthError('PASSWORD_CONFLICT');
        await lockActiveSession(tx, actor);
        const changed = await tx.user.updateMany({
          where: { id: actor.id, passwordHash: before.passwordHash }, data: { passwordHash },
        });
        if (changed.count !== 1) throw new AuthError('PASSWORD_CONFLICT');
        const revoked = await tx.authSession.updateMany({
          where: { userId: actor.id, revokedAt: null }, data: { revokedAt: new Date() },
        });
        if (!revoked.count) throw new AuthError('DATABASE_FAILURE');
      });
    },
    login(verified: Account & { passwordHash: string }) {
      return transaction(async tx => {
        await lockUser(tx, verified.id);
        const user = await tx.user.findUnique({ where: { id: verified.id } });
        if (!user || user.passwordHash !== verified.passwordHash || user.email !== verified.email)
          throw new AuthError('INVALID_CREDENTIALS');
        const session = await tx.authSession.create({ data: { userId: user.id } });
        return issue(tx, user, session.id, null);
      });
    },
    async refresh(token: unknown) {
      if (!validRefreshFormat(token)) throw new AuthError('INVALID_TOKEN');
      const result = await transaction(tx => exchange(tx, hashRefreshToken(token), false));
      if (!result) throw new AuthError('INVALID_TOKEN');
      return result;
    },
    async logout(token: unknown) {
      if (validRefreshFormat(token)) await transaction(tx => exchange(tx, hashRefreshToken(token), true));
    },
    async identity(accessToken: string) {
      return (await authenticate(accessToken)).identity;
    },
  };
}
