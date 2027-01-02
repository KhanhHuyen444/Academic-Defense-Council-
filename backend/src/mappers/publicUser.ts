import type { User } from '@prisma/client';

export type Account = Pick<User, 'id' | 'email' | 'fullName' | 'studentCode' | 'role'>;

export function publicUser(user: Account) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.fullName,
    student_code: user.studentCode,
    role: user.role,
  };
}
