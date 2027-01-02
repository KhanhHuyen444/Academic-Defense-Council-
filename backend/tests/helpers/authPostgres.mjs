import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';

const backend = fileURLToPath(new URL('../../', import.meta.url));
const migrations = ['0_baseline', '1_normalize_uuid', '20261229_d323_tech_logs_and_assessment',
  '20261230_d72_assessment_hitl', '20270102093356_d111_authentication'];

function docker(args, env = process.env, optional = false) {
  const result = spawnSync('docker', args, {env, timeout: 30000, encoding:'utf8', windowsHide:true});
  if (result.status !== 0) {
    if (optional) return null;
    throw new Error('docker ' + args[0] + ' failed: exit ' + result.status);
  }
  return result.stdout.trim();
}

function checkMode() {
  assert.ok(process.env.NODE_ENV === 'test' && process.env.AUTH_DEMO_BYPASS === 'false' &&
    process.env.D111_PG_TEST === '1', 'Explicit isolated test mode required');
  assert.ok(!process.env.DOCKER_HOST && !process.env.DIRECT_URL && !process.env.DIRECT_DATABASE_URL);
  assert.doesNotMatch(readFileSync(backend + 'prisma/schema.prisma','utf8'), /\bdirectUrl\s*=/);
}

export async function provision() {
  checkMode();
  assert.equal(docker(['context','show']),'desktop-linux');
  const run = randomUUID().replaceAll('-','');
  const name = 'adc-d111-auth-test-' + run;
  const database = 'd111_auth_' + run;
  const user = 'd111_' + run;
  const secret = randomBytes(32).toString('base64url');
  const id = docker(['run','--detach','--rm','--pull=never','--name',name,'--label','adc.d111='+run,
    '--tmpfs','/var/lib/postgresql/data:rw,size=512m','-p','127.0.0.1::5432',
    '-e','POSTGRES_DB','-e','POSTGRES_USER','-e','POSTGRES_PASSWORD','postgres:16'],
    {...process.env, POSTGRES_USER:user, POSTGRES_PASSWORD:secret, POSTGRES_DB:database});
  assert.match(id,/^[a-f0-9]{64}$/);
  console.log('D111 created '+name+' ID '+id);

  function inspect() {
    const format = '{{.Id}} {{.Name}} {{index .Config.Labels "adc.d111"}} {{.State.Running}}';
    assert.equal(docker(['inspect','--format',format,id]),id+' /'+name+' '+run+' true');
    const tmp = JSON.parse(docker(['inspect','--format','{{json .HostConfig.Tmpfs}}',id]));
    assert.ok(tmp['/var/lib/postgresql/data']);
    const mounts = JSON.parse(docker(['inspect','--format','{{json .Mounts}}',id]));
    assert.ok(mounts.every(m=>m.Type==='tmpfs'));
    const binding = docker(['port',id,'5432/tcp']);
    assert.match(binding,/^127\.0\.0\.1:\d+$/);
    const port = binding.split(':')[1];
    assert.ok(Number(port)>=1024 && port!=='5432');
    return port;
  }

  let db;
  async function cleanup() {
    try { await db?.$disconnect(); }
    finally {
      inspect();
      docker(['stop','--time','5',id]);
      assert.equal(docker(['ps','-aq','--no-trunc','--filter','id='+id]),'');
      console.log('D111 removed verified container and tmpfs '+id);
    }
  }

  try {
    const port = inspect();
    const exec = ['exec',id];
    let ready = false;
    for (let i=0; i<45; i++) {
      if (docker([...exec,'pg_isready','-h','127.0.0.1','-U',user,'-d',database],process.env,true)!==null) {
        ready=true;
        break;
      }
      await delay(500);
    }
    assert.ok(ready,'Postgres readiness timeout');
    const cluster=docker([...exec,'psql','-XAt','-U',user,'-d',database,'-c',
      'SELECT system_identifier::text FROM pg_catalog.pg_control_system()']);
    assert.match(cluster,/^[1-9]\d+$/);
    const url = new URL('postgresql://127.0.0.1:'+port+'/'+database+'?schema=public');
    url.username=user;
    url.password=secret;
    Object.assign(process.env,{DATABASE_URL:url.href,D111_TEST_ID:run,D111_TEST_PORT:port,
      JWT_ACCESS_SECRET:randomBytes(32).toString('base64url'),FRONTEND_ORIGIN:'https://app.example.org'});
    db=new PrismaClient({datasourceUrl:url.href});
    async function verify(client) {
      checkMode();
      assert.ok(process.env.DATABASE_URL===url.href && url.hostname==='127.0.0.1' &&
        url.port===port && url.pathname==='/'+database);
      const [row]=await client.$queryRaw`SELECT system_identifier::text AS cluster, current_user::text AS usr,
        current_database() AS db, current_schema() AS schema, current_setting('server_version') AS version
        FROM pg_catalog.pg_control_system()`;
      assert.ok(row.cluster===cluster && row.usr===user && row.db===database && row.schema==='public');
      assert.match(row.version,/^16\./);
      return row.version.split(' ')[0];
    }
    const version=await verify(db);
    process.env.TEST_PG_CLUSTER=cluster;
    console.log('D111 PG '+version+' loopback port '+port+' cluster matched independently');
    async function migrate(command) {
      assert.equal(inspect(),port);
      await verify(db);
      const r=spawnSync(process.execPath,['node_modules/prisma/build/index.js','migrate',command],
        {cwd:backend,windowsHide:true,timeout:45000,encoding:'utf8'});
      console.log('D111 migrate '+command+' exit '+r.status);
      if(r.status!==0) {
        const message = r.stdout + r.stderr;
        throw new Error('Migration failure '+(message.match(/P\d{4}/)?.[0]??'')+' '+migrations.filter(m=>message.includes(m)).join(','));
      }
    }
    async function history() {
      const rows=await db.$queryRaw`SELECT migration_name, finished_at, rolled_back_at, id
        FROM _prisma_migrations ORDER BY started_at`;
      assert.deepEqual(rows.map(r=>r.migration_name),migrations);
      assert.ok(rows.every(r=>r.finished_at && !r.rolled_back_at));
      return rows.map(r=>r.id);
    }
    await migrate('deploy');
    const first=await history();
    await migrate('status');
    await migrate('deploy');
    assert.deepEqual(await history(),first);
    assert.equal(inspect(),port);
    await verify(db);
    console.log('D111 five migrations committed in order, redeploy unchanged');
    return {db,cleanup,verify};
  } catch(error) {
    await cleanup();
    throw error;
  }
}
