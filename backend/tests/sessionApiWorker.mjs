// Only started by sessionApi.postgres.test.mjs, on an ephemeral loopback port.
import { once } from 'node:events';
import { join } from 'node:path';
import { createApp } from '../dist/app.js';
import { prisma } from '../dist/lib/prisma.js';
import { createDocumentService } from '../dist/services/documentService.js';
import { createFileStorage } from '../dist/services/fileStorageService.js';

if (!process.send || !process.env.TEST_PG_CLUSTER) throw new Error('IPC test runner required');
const root = process.argv[2];
const service = createDocumentService({storage:createFileStorage(root)});
const server = createApp({service,uploadDirectory:join(root,'tmp')}).listen(0,'127.0.0.1');
await once(server,'listening');
process.once('disconnect',async()=>{
  const closed = once(server,'close');
  server.close();
  server.closeAllConnections();
  await closed;
  await prisma.$disconnect();
});
process.send(server.address().port);
