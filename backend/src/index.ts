import dotenv from 'dotenv';
import { createApp } from './app.js';
import { startAssessmentWorker } from './services/assessmentService.js';
import { resolveIngestTimeoutMs } from './clients/aiServiceClient.js';
import { createRagIngestionService } from './services/ragIngestionService.js';

dotenv.config({ path: '../.env' });
// Fail fast on invalid AI_SERVICE_INGEST_TIMEOUT_MS before listening or running startup recovery.
resolveIngestTimeoutMs();

const app = createApp();
const PORT = process.env.BACKEND_PORT || 4000;
const ragIngestion = createRagIngestionService();

app.listen(PORT, () => {
  startAssessmentWorker();
  console.log(`Backend running on http://localhost:${PORT}`);
  void ragIngestion.recoverPendingDocuments().catch(() => {
    console.error('RAG startup recovery failed');
  });
});
