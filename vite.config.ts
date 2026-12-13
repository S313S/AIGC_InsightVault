import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import homepage from './api/homepage.js';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '');
  return {
    server: {
      port: 3000,
      host: '0.0.0.0',
      proxy: {
        '/api': {
          target: 'https://aigc-insight-vault.vercel.app',
          changeOrigin: true,
          secure: false,
        }
      }
    },
    plugins: [
      react(),
      {
        name: 'local-homepage-api',
        configureServer(server) {
          server.middlewares.use('/api/homepage', (req, res) => {
            const response = {
              setHeader: (key: string, value: string) => res.setHeader(key, value),
              status(code: number) { res.statusCode = code; return this; },
              end: () => res.end(),
              json(value: unknown) {
                res.setHeader('Content-Type', 'application/json; charset=utf-8');
                res.end(JSON.stringify(value));
              },
            };
            void homepage(req, response, { ...process.env, ...env });
          });
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      }
    }
  };
});
