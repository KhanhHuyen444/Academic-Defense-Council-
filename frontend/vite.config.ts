import { fileURLToPath } from 'node:url'
import { env } from 'node:process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  // Node test workers default to isolated MOCK. HTTP suites override both keys inline.
  ...(env.NODE_TEST_CONTEXT && {
    envDir: false,
    envPrefix: [],
    define: {
      'import.meta.env.VITE_USE_MOCK': JSON.stringify('true'),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify('http://127.0.0.1:1'),
    },
  }),
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
})
