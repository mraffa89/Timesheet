import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { verifySmtp, sendMail, getFiscalIssRates, updateFiscalIssRates } from './server.js'

function smtpVitePlugin() {
  return {
    name: 'smtp-vite-plugin',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const cleanUrl = (req.url || '').split('?')[0];
        if (req.method === 'GET' && cleanUrl === '/api/fiscal/iss-rates') {
          try {
            const result = await getFiscalIssRates(req);
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = 200;
            res.end(JSON.stringify(result));
          } catch (err) {
            res.setHeader('Content-Type', 'application/json');
            res.statusCode = err.statusCode || 500;
            res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao consultar alíquotas de ISS' }));
          }
          return;
        }
        if (req.method === 'POST' && (cleanUrl === '/api/test-smtp' || cleanUrl === '/api/send-email' || cleanUrl === '/api/fiscal/iss-rates')) {
          let rawBody = '';
          req.on('data', chunk => { rawBody += chunk; });
          req.on('end', async () => {
            try {
              const payload = JSON.parse(rawBody || '{}');
              res.setHeader('Content-Type', 'application/json');

              if (cleanUrl === '/api/test-smtp') {
                const result = await verifySmtp(payload);
                res.statusCode = 200;
                res.end(JSON.stringify(result));
                return;
              }

              if (cleanUrl === '/api/send-email') {
                const result = await sendMail(payload);
                res.statusCode = 200;
                res.end(JSON.stringify({ 
                  success: true, 
                  messageId: result.messageId,
                  message: 'E-mail enviado diretamente via SMTP com o relatório em PDF anexo!' 
                }));
                return;
              }

              if (cleanUrl === '/api/fiscal/iss-rates') {
                const result = await updateFiscalIssRates(req, payload);
                res.statusCode = 200;
                res.end(JSON.stringify(result));
                return;
              }
            } catch (err) {
              res.statusCode = err.statusCode || 500;
              res.end(JSON.stringify({ success: false, error: err.message || 'Erro ao processar requisição' }));
            }
          });
          return;
        }
        next();
      });
    }
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    smtpVitePlugin()
  ],
  server: {
    proxy: {
      '/api/asaas-prod': {
        target: 'https://api.asaas.com/v3',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/asaas-prod/, ''),
        headers: {
          Origin: 'https://api.asaas.com'
        }
      },
      '/api/asaas-sandbox': {
        target: 'https://sandbox.asaas.com/v3',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/asaas-sandbox/, ''),
        headers: {
          Origin: 'https://sandbox.asaas.com'
        }
      }
    }
  }
})
