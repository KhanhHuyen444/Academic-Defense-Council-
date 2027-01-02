import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { publicUser, type Account } from '../mappers/publicUser.js';
import { AuthError } from '../types/authError.js';
import { validateLogin, validateRegister } from '../utils/authValidation.js';
import { hashPassword, verifyPassword } from './passwordService.js';
import { createAuthSessions } from './authSessionService.js';
import { assertAccessConfigured } from './tokenService.js';

type StoredAccount = Account & { passwordHash: string };
type NewStudent = Omit<StoredAccount, 'id' | 'role'> & { role: 'STUDENT' };

export interface AccountStore {
  lookup(email: string): Promise<StoredAccount[]>;
  create(data: NewStudent): Promise<Account>;
}

// Match JS trim for legacy rows. Two results suffice to detect ambiguous identities.
const whitespace = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
export function normalizedEmailFilter(email: string) {
  return Prisma.sql`lower(btrim(email, ${whitespace}) COLLATE "C") = ${email}`;
}

const accounts: AccountStore = {
  lookup(email) {
    return prisma.$queryRaw<StoredAccount[]>`
      SELECT id, email, full_name AS "fullName", student_code AS "studentCode",
             role, password_hash AS "passwordHash"
      FROM users WHERE ${normalizedEmailFilter(email)}
      LIMIT 2`;
  },
  create(data) {
    return prisma.user.create({
      data,
      select: { id: true, email: true, fullName: true, studentCode: true, role: true },
    });
  },
};

function emailConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = error.meta?.target;
  return target === 'users_email_key' || (Array.isArray(target) && target.length === 1 && target[0] === 'email');
}

export function createAuthService(store: AccountStore = accounts, sessions = createAuthSessions()) {
  async function lookup(email: string) {
    try {
      return await store.lookup(email);
    } catch {
      throw new AuthError('DATABASE_FAILURE');
    }
  }

  async function verifyCredentials(input: unknown) {
    const { email, password } = validateLogin(input);
    const matches = await lookup(email);
    const user = matches.length === 1 ? matches[0] : undefined;
    const valid = await verifyPassword(password, user?.passwordHash ?? null);
    if (!user || !valid) throw new AuthError('INVALID_CREDENTIALS');
    return user;
  }

  return {
    async register(input: unknown) {
      const { email, password, fullName, studentCode } = validateRegister(input);
      if ((await lookup(email)).length) throw new AuthError('EMAIL_ALREADY_EXISTS');
      const passwordHash = await hashPassword(password);
      let user: Account;
      try {
        user = await store.create({ email, fullName, studentCode, passwordHash, role: 'STUDENT' });
      } catch (error) {
        throw new AuthError(emailConflict(error) ? 'EMAIL_ALREADY_EXISTS' : 'DATABASE_FAILURE');
      }
      return publicUser(user);
    },

    async verifyCredentials(input: unknown) {
      return publicUser(await verifyCredentials(input));
    },
    async login(input: unknown) {
      assertAccessConfigured();
      return sessions.login(await verifyCredentials(input));
    },
    refresh: sessions.refresh,
    authenticate: sessions.authenticate,
    updateProfile: sessions.updateProfile,
    changePassword: sessions.changePassword,
    logout: sessions.logout,
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
