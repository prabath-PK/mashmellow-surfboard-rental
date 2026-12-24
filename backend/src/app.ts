// The API part of the server, shared by server.ts and the automated tests.
import express from 'express';
import { apiRouter } from './routes.ts';
import { whatsappWebhookRouter } from './whatsapp/routes.ts';

export function createApiApp(app: express.Express = express()): express.Express {
  app.set('trust proxy', 1);
  // Before the JSON parser: Meta's signature is checked over the raw body.
  app.use('/api/whatsapp/webhook', whatsappWebhookRouter);
  app.use(express.json({ limit: '10mb' }));
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });
  app.use('/api', apiRouter);
  return app;
}
