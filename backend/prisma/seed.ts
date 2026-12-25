import dotenv from 'dotenv';
import { PrismaClient, UserRole } from '@prisma/client';

dotenv.config({ path: '../.env' });

const prisma = new PrismaClient();

async function main() {
  const demoUsers = [
    {
      id: '00000000-0000-0000-0000-000000000001',
      email: 'student@demo.edu',
      passwordHash: 'demo-password-hash',
      fullName: 'Sinh viên Mẫu',
      studentCode: 'SV001',
      role: UserRole.STUDENT,
    },
    {
      id: '00000000-0000-0000-0000-000000000002',
      email: 'lecturer@demo.edu',
      passwordHash: 'demo-password-hash',
      fullName: 'Giảng viên Mẫu',
      studentCode: null,
      role: UserRole.LECTURER,
    },
  ];

  for (const user of demoUsers) {
    await prisma.user.upsert({
      where: { id: user.id },
      update: {
        email: user.email,
        fullName: user.fullName,
        studentCode: user.studentCode,
        role: user.role,
      },
      create: user,
    });
  }

  console.log('Seeded demo users: student@demo.edu, lecturer@demo.edu');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
