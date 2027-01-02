import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma.js';
import { normalizedEmailFilter } from '../src/services/authService.js';
import { hashPassword } from '../src/services/passwordService.js';
import { validateLecturer } from '../src/utils/authValidation.js';
import { AuthError } from '../src/types/authError.js';

type Input = { email: string; fullName: string; password: string; confirmation: string };
type Client = Pick<typeof prisma, '$transaction' | '$disconnect'>;
class Refusal extends Error {}

function target(env: NodeJS.ProcessEnv) {
  if (!['local', 'development', 'test'].includes(env.NODE_ENV ?? ''))
    throw new Refusal('Chỉ cho phép NODE_ENV local, development hoặc test.');
  const cluster = env.TEST_PG_CLUSTER;
  if (!cluster || !/^[1-9]\d{0,19}$/.test(cluster))
    throw new Refusal('Cần TEST_PG_CLUSTER đã xác minh độc lập.');
  const raw = env.DATABASE_URL;
  if (!raw || !URL.canParse(raw)) throw new Refusal('Thiếu hoặc sai DATABASE_URL.');
  const url = new URL(raw);
  const run = env.D111_TEST_ID;
  const db = run ? 'd111_auth_' + run : 'defense_council';
  const port = run ? env.D111_TEST_PORT : '5432';
  if (run && (env.NODE_ENV !== 'test' || env.D111_PG_TEST !== '1' || env.AUTH_DEMO_BYPASS !== 'false' ||
      !/^[a-f0-9]{32}$/.test(run) || url.hostname !== '127.0.0.1' || url.username !== 'd111_' + run ||
      !port || Number(port) < 1024 || port === '5432'))
    throw new Refusal('Cấu hình PostgreSQL test D11.1 không hợp lệ.');
  if (url.protocol !== 'postgresql:' || !['localhost','127.0.0.1'].includes(url.hostname) ||
      url.port !== port || url.pathname !== '/' + db || url.search !== '?schema=public' ||
      url.hash || !url.username || !url.password)
    throw new Refusal('Chỉ cho phép database demo/test cục bộ đã cấu hình.');
  return { cluster, db, user: run ? url.username : undefined };
}

export async function promptLecturer(input = process.stdin, output = process.stdout): Promise<Input> {
  if (!input.isTTY || !output.isTTY) throw new Refusal('Cần terminal tương tác.');
  const raw = input.isRaw;
  let hidden = false;
  const display = new Writable({
    write(chunk, _encoding, done) {
      if (!hidden) output.write(chunk);
      done();
    },
  });
  const cancel = new AbortController();
  const rl = createInterface({ input, output: display, terminal: true, historySize: 0 });
  const abort = () => cancel.abort();
  rl.on('SIGINT', abort);
  rl.on('close', abort);
  process.once('SIGINT', abort);
  async function ask(label: string, secret = false) {
    hidden = secret;
    if (hidden) output.write(label);
    const value = await rl.question(hidden ? '' : label, { signal: cancel.signal });
    if (hidden) output.write('\n');
    return value;
  }
  try {
    const email = await ask('Email: ');
    const fullName = await ask('Họ tên: ');
    const password = await ask('Mật khẩu (ẩn): ', true);
    const confirmation = await ask('Xác nhận (ẩn): ', true);
    return { email, fullName, password, confirmation };
  } catch {
    throw new Refusal('Đã hủy nhập tài khoản.');
  } finally {
    process.off('SIGINT', abort);
    rl.close();
    input.setRawMode(raw);
    display.end();
    output.write('\n');
  }
}

export async function runLecturer(db: Client, env: NodeJS.ProcessEnv, prompt: () => Promise<Input>,
  report: (message: string) => void): Promise<number> {
  try {
    const expected = target(env);
    const input = await prompt();
    if (input.password !== input.confirmation) throw new Refusal('Xác nhận mật khẩu không khớp.');
    const { email, password, fullName } = validateLecturer(input.email, input.password, input.fullName);
    const passwordHash = await hashPassword(password);
    await db.$transaction(async tx => {
      const [identity] = await tx.$queryRaw<{ cluster: string; db: string; schema: string; usr: string }[]>`
        SELECT system_identifier::text AS cluster, current_database() AS db, current_schema() AS schema, current_user::text AS usr
        FROM pg_catalog.pg_control_system()`;
      if (identity?.cluster !== expected.cluster || identity.db !== expected.db || identity.schema !== 'public' ||
          (expected.user && identity.usr !== expected.user))
        throw new Refusal('Database đích không khớp cluster demo/test đã xác minh.');
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM public.users WHERE ${normalizedEmailFilter(email)} LIMIT 1`;
      if (rows.length) throw new Refusal('Tài khoản đã tồn tại. Không thay đổi dữ liệu.');
      await tx.user.create({
        data: { email, fullName, passwordHash, studentCode: null, role: 'LECTURER' },
        select: { id: true },
      });
    });
    report('Đã tạo tài khoản LECTURER.');
    return 0;
  } catch (error) {
    if (error instanceof Refusal) report(error.message);
    else if (error instanceof AuthError) report('Email, họ tên hoặc mật khẩu không hợp lệ.');
    else if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
      report('Tài khoản đã tồn tại hoặc xung đột khóa duy nhất.');
    else report('Không thể xác nhận việc tạo tài khoản. Kiểm tra database trước khi thử lại.');
    return 1;
  } finally {
    await db.$disconnect();
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 2) {
      console.error('Không nhận đối số. Hãy nhập trong terminal.');
      process.exitCode = 1;
    } else {
      process.exitCode = await runLecturer(prisma, process.env, promptLecturer, console.log);
    }
  } catch {
    console.error('Không thể hoàn tất thao tác với database.');
    process.exitCode = 1;
  }
}
