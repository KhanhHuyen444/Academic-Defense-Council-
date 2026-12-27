import { randomBytes } from 'node:crypto';
import { UserRole } from '@prisma/client';
import { prisma } from '../src/lib/prisma.js';

const demoUsers = [
  {
    id: '00000000-0000-0000-0000-000000000001',
    email: 'student@demo.edu',
    role: UserRole.STUDENT,
    fullName: 'Sinh viên mẫu',
    studentCode: 'SV001',
  },
  {
    id: '00000000-0000-0000-0000-000000000002',
    email: 'lecturer@demo.edu',
    role: UserRole.LECTURER,
    fullName: 'Giảng viên mẫu',
    studentCode: null,
  },
] as const;

async function seed() {
  if (process.env.AUTH_DEMO_BYPASS !== 'true' || process.env.NODE_ENV === 'production') {
    throw new Error('Demo seed disabled');
  }

  await prisma.$transaction(async (tx) => {
    for (const user of demoUsers) {
      const saved = await tx.user.upsert({
        where: { id: user.id },
        update: {},
        // Demo accounts have no usable password.
        create: { ...user, passwordHash: 'disabled:' + randomBytes(32).toString('hex') },
      });
      if (saved.email !== user.email || saved.role !== user.role) {
        throw new Error('Demo identity conflict');
      }
    }
  });
}

seed()
  .finally(() => prisma.$disconnect())
  .catch(() => {
    console.error('Demo seed failed. Check environment, database and demo identities.');
    process.exitCode = 1;
  });
