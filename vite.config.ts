import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const ALLOWED_RADAR_PATH_REGEX = /^\/(file_list\.json(\?.*)?|\d{8}\/(\d{6}_dbz\.png|\d{6}\.png))$/;

function radarProxyGuardPlugin(): Plugin {
  return {
    name: 'radar-proxy-guard',
    configureServer(server) {
      server.middlewares.use('/api/radar', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.statusCode = 405;
          res.end('Method Not Allowed');
          return;
        }
        const rawUrl = req.url ?? '/';
        if (!ALLOWED_RADAR_PATH_REGEX.test(rawUrl)) {
          res.statusCode = 403;
          res.end('Forbidden radar path');
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), radarProxyGuardPlugin()],
  server: {
    proxy: {
      '/api/radar': {
        target: 'https://www2.contingencias.mendoza.gov.ar/radar/web',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/radar/, ''),
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        },
      },
    },
  },
});
