import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { verifyPublicData } from './verify_public_data.mjs';
import { localDataMiddleware } from './local_data_middleware.mjs';

export default defineConfig({
  plugins: [
    {
      name: 'verify-public-demo-data',
      apply: 'build',
      buildStart() {
        verifyPublicData(fileURLToPath(new URL('./public/data/', import.meta.url)));
      },
    },
    {
      name: 'local-viewer-data',
      apply: 'serve',
      configureServer(server) {
        server.middlewares.use(localDataMiddleware(fileURLToPath(new URL('./local_data/', import.meta.url))));
      },
    },
  ],
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true,
    open: false,
  },
  build: {
    outDir: 'dist',
  },
});
