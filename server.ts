import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import {
  formatApiError,
  handleAnalyzeAnswer,
  handleGenerateQuestions,
  handleParseJd,
  verifyAuthorizationHeader,
} from './server/interviewService.ts';

// Load local env files without overriding already-set host environment variables
dotenv.config({ path: '.env.local' });
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function requireFirebaseAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    await verifyAuthorizationHeader(req.headers.authorization);
    next();
  } catch (err) {
    const formatted = formatApiError(err, 'Authentication failed.');
    res.status(formatted.status).json(formatted.body);
  }
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.post('/api/interview/parse-jd', requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const result = await handleParseJd(req.body);
      res.json(result);
    } catch (err) {
      const formatted = formatApiError(err, 'Failed to parse job description.');
      res.status(formatted.status).json(formatted.body);
    }
  });

  app.post(
    '/api/interview/generate-questions',
    requireFirebaseAuth,
    async (req: Request, res: Response) => {
      try {
        const result = await handleGenerateQuestions(req.body);
        res.json(result);
      } catch (err) {
        const formatted = formatApiError(err, 'Failed to generate interview questions.');
        res.status(formatted.status).json(formatted.body);
      }
    }
  );

  app.post(
    '/api/interview/analyze-answer',
    requireFirebaseAuth,
    async (req: Request, res: Response) => {
      try {
        const result = await handleAnalyzeAnswer(req.body);
        res.json(result);
      } catch (err) {
        const formatted = formatApiError(err, 'Failed to analyze interview answer.');
        res.status(formatted.status).json(formatted.body);
      }
    }
  );

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

createApp().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
