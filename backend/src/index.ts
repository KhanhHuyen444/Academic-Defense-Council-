import dotenv from 'dotenv';
import { createApp } from './app.js';
import { createRagIngestionService } from './services/ragIngestionService.js';

dotenv.config({ path: '../.env' });

const app = createApp();
const PORT = process.env.BACKEND_PORT || 4000;
const ragIngestion = createRagIngestionService();

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
  void ragIngestion.recoverPendingDocuments().catch(() => {
    console.error('RAG startup recovery failed');
  });
});
