import dotenv from 'dotenv';
import { createApp } from './app.js';

dotenv.config({ path: '../.env' });

const app = createApp();
const PORT = process.env.BACKEND_PORT || 4000;

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});
