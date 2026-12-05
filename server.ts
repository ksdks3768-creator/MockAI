import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const SPEED_MODEL = 'gemini-4-hydrogen';

const ALLOWED_INTERVIEW_TYPES = new Set([
  'Human Resources',
  'Technical',
  'Panel Interview',
]);

const ALLOWED_DIFFICULTIES = new Set(['Easy', 'Medium', 'Hard', 'Expert']);

const ALLOWED_LANGUAGES = new Set([
  'English',
  'Hindi',
  'Spanish',
  'French',
  'German',
  'Chinese',
  'Japanese',
]);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function loadFirebaseProjectId(): string {
  const configPath = path.resolve(__dirname, 'firebase-applet-config.json');
  const raw = fs.readFileSync(configPath, 'utf8');
  const parsed = JSON.parse(raw) as { projectId?: string };
  if (!parsed.projectId) {
    throw new Error('Missing projectId in firebase-applet-config.json');
  }
  return parsed.projectId;
}

const FIREBASE_PROJECT_ID = loadFirebaseProjectId();
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

interface CachedJwks {
  keys: Map<string, crypto.KeyObject>;
  expiresAt: number;
}

let jwksCache: CachedJwks | null = null;

async function fetchFirebasePublicKeys(forceRefresh = false): Promise<Map<string, crypto.KeyObject>> {
  const now = Date.now();
  if (!forceRefresh && jwksCache && jwksCache.expiresAt > now) {
    return jwksCache.keys;
  }

  const response = await fetch(FIREBASE_JWKS_URL);
  if (!response.ok) {
    throw new HttpError(503, 'Unable to verify authentication credentials right now.');
  }

  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const ttlMs = maxAgeMatch ? Number(maxAgeMatch[1]) * 1000 : 300_000;

  const data = (await response.json()) as {
    keys?: Array<crypto.JsonWebKey & { kid?: string }>;
  };

  const keys = new Map<string, crypto.KeyObject>();
  for (const jwk of data.keys || []) {
    if (jwk.kid) {
      keys.set(jwk.kid, crypto.createPublicKey({ key: jwk, format: 'jwk' }));
    }
  }

  jwksCache = {
    keys,
    expiresAt: now + Math.max(60_000, ttlMs),
  };

  return keys;
}

async function verifyFirebaseIdToken(token: string): Promise<{ uid: string; email?: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new HttpError(401, 'Invalid authentication token.');
  }

  const [headerB64, payloadB64, signatureB64] = parts;
  let header: { alg?: string; kid?: string };
  let payload: {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new HttpError(401, 'Malformed authentication token.');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

  if (
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    payload.aud !== FIREBASE_PROJECT_ID ||
    payload.iss !== expectedIssuer ||
    typeof payload.sub !== 'string' ||
    payload.sub.length === 0 ||
    payload.sub.length > 128 ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSeconds ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSeconds + 300 ||
    payload.email_verified !== true
  ) {
    throw new HttpError(401, 'Authentication token is expired or invalid.');
  }

  let keys = await fetchFirebasePublicKeys(false);
  let publicKey = keys.get(header.kid);
  if (!publicKey) {
    keys = await fetchFirebasePublicKeys(true);
    publicKey = keys.get(header.kid);
  }
  if (!publicKey) {
    throw new HttpError(401, 'Unable to match authentication signing key.');
  }

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
  const signature = Buffer.from(signatureB64, 'base64url');
  const isValid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);

  if (!isValid) {
    throw new HttpError(401, 'Authentication signature verification failed.');
  }

  return { uid: payload.sub, email: payload.email };
}

async function requireFirebaseAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Please sign in with Google to use the interview coach.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Please sign in with Google to use the interview coach.' });
    return;
  }

  try {
    await verifyFirebaseIdToken(token);
    next();
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 401;
    const message = err instanceof Error ? err.message : 'Authentication failed.';
    res.status(status).json({ error: message });
  }
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'PLACEHOLDER_API_KEY') {
    throw new HttpError(
      500,
      'Gemini API key is not configured. Please check your API key in Settings > Secrets.'
    );
  }
  if (!cachedAiClient || cachedApiKey !== apiKey) {
    cachedAiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
    cachedApiKey = apiKey;
  }
  return cachedAiClient;
}

function getUpstreamErrorStatus(err: unknown): number {
  if (err instanceof HttpError) return err.status;
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = Number((err as { status?: unknown }).status);
    if (Number.isInteger(status) && status >= 400 && status < 600) {
      return status;
    }
  }
  return 500;
}

function isRetryableError(err: unknown): boolean {
  const status = getUpstreamErrorStatus(err);
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function withRetry<T>(operation: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts || !isRetryableError(err)) {
        break;
      }
      const delayMs = 350 * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

function sendRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }

  const status = getUpstreamErrorStatus(err);
  const rawMessage = err instanceof Error ? err.message : fallbackMessage;
  console.error('[API Error]', status, rawMessage);

  if (
    status === 403 ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    res.status(status === 400 ? 400 : 403).json({
      error: 'Unable to authenticate with the Gemini API. Please check your API key in Settings > Secrets.',
    });
    return;
  }

  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    res.status(429).json({
      error: 'The AI service is temporarily rate-limited. Please wait a moment and try again.',
    });
    return;
  }

  res.status(status >= 400 && status < 600 ? status : 500).json({
    error: fallbackMessage,
  });
}

function validateString(value: unknown, fieldName: string, minLen: number, maxLen: number): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new HttpError(400, `${fieldName} must be between ${minLen} and ${maxLen} characters.`);
  }
  return trimmed;
}

function validateStringArray(
  value: unknown,
  fieldName: string,
  maxItems: number,
  maxItemLen: number
): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, `${fieldName} must be an array.`);
  }
  if (value.length > maxItems) {
    throw new HttpError(400, `${fieldName} cannot exceed ${maxItems} items.`);
  }
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim().slice(0, maxItemLen))
    .filter((item) => item.length > 0);
}

async function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  app.post('/api/interview/parse-jd', requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const jd = validateString(req.body?.jd, 'Job description', 1, 20_000);
      const ai = getGeminiClient();

      const prompt = `Parse the following job description. Extract the specific job title, key skills, and responsibilities. Return the result as a JSON object with three keys: "jobTitle", "skills", and "responsibilities".

Job Description:
---
${jd}
---
`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: SPEED_MODEL,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                jobTitle: { type: Type.STRING },
                skills: { type: Type.ARRAY, items: { type: Type.STRING } },
                responsibilities: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ['jobTitle', 'skills', 'responsibilities'],
            },
          },
        })
      );

      const text = response.text;
      if (!text) {
        throw new HttpError(502, 'The AI returned an empty response while parsing the job description.');
      }

      const parsed = JSON.parse(text.trim());
      res.json(parsed);
    } catch (err) {
      sendRouteError(res, err, 'Failed to parse job description.');
    }
  });

  app.post('/api/interview/generate-questions', requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const jobDetailsInput = req.body?.jobDetails;
      if (!jobDetailsInput || typeof jobDetailsInput !== 'object') {
        throw new HttpError(400, 'jobDetails is required.');
      }

      const jobTitle = validateString(jobDetailsInput.jobTitle, 'jobTitle', 1, 300);
      const skills = validateStringArray(jobDetailsInput.skills ?? [], 'skills', 50, 120);
      const interviewType = validateString(req.body?.interviewType, 'interviewType', 1, 64);
      const difficulty = validateString(req.body?.difficulty, 'difficulty', 1, 32);
      const language = validateString(req.body?.language, 'language', 1, 32);
      const customQuestionTexts = validateStringArray(
        req.body?.customQuestionTexts ?? [],
        'customQuestionTexts',
        20,
        500
      );

      if (!ALLOWED_INTERVIEW_TYPES.has(interviewType)) {
        throw new HttpError(400, 'Invalid interview type.');
      }
      if (!ALLOWED_DIFFICULTIES.has(difficulty)) {
        throw new HttpError(400, 'Invalid difficulty level.');
      }
      if (!ALLOWED_LANGUAGES.has(language)) {
        throw new HttpError(400, 'Unsupported language.');
      }

      const ai = getGeminiClient();
      const prompt = `You are an expert interviewer. Generate 5 unique questions in ${language} for a ${difficulty} level ${interviewType}.

Job Details:
- Title: ${jobTitle}
- Skills: ${skills.join(', ')}

Instructions:
- Output questions, personas, and keywords in ${language}.
- Personas should be diverse (e.g., Senior Engineer, HR Manager, VP of Product).
${customQuestionTexts.length > 0 ? `- Incorporate these custom themes: ${customQuestionTexts.join(', ')}` : ''}
`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: SPEED_MODEL,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                questions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      question: { type: Type.STRING },
                      persona: { type: Type.STRING },
                      keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                    },
                    required: ['question', 'persona', 'keywords'],
                  },
                },
              },
              required: ['questions'],
            },
          },
        })
      );

      const text = response.text;
      if (!text) {
        throw new HttpError(502, 'The AI returned an empty response while generating questions.');
      }

      const parsed = JSON.parse(text.trim()) as { questions?: unknown[] };
      if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
        throw new HttpError(502, 'The AI failed to generate interview questions.');
      }

      res.json({ questions: parsed.questions });
    } catch (err) {
      sendRouteError(res, err, 'Failed to generate interview questions.');
    }
  });

  app.post('/api/interview/analyze-answer', requireFirebaseAuth, async (req: Request, res: Response) => {
    try {
      const question = validateString(req.body?.question, 'question', 1, 2000);
      const answer = validateString(req.body?.answer, 'answer', 1, 10_000);
      const keywords = validateStringArray(req.body?.keywords ?? [], 'keywords', 30, 120);
      const language = validateString(req.body?.language, 'language', 1, 32);

      if (!ALLOWED_LANGUAGES.has(language)) {
        throw new HttpError(400, 'Unsupported language.');
      }

      const ai = getGeminiClient();
      const prompt = `Analyze the candidate's answer to the interview question.

Question: "${question}"
Expected Keywords: ${keywords.length > 0 ? keywords.join(', ') : 'None specified'}
Candidate Answer: "${answer}"
Language: ${language}

Evaluate strengths, weaknesses, matched and missed keywords, provide an ideal response, a concise spokenFeedback summary, and a numeric score (0-10) with rating ('Beginner', 'Intermediate', or 'Advanced').
Ensure all text feedback is in ${language}.`;

      const response = await withRetry(() =>
        ai.models.generateContent({
          model: SPEED_MODEL,
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
                weaknesses: { type: Type.ARRAY, items: { type: Type.STRING } },
                idealAnswer: { type: Type.STRING },
                spokenFeedback: { type: Type.STRING },
                matchedKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                missedKeywords: { type: Type.ARRAY, items: { type: Type.STRING } },
                score: { type: Type.NUMBER },
                rating: { type: Type.STRING, enum: ['Beginner', 'Intermediate', 'Advanced'] },
              },
              required: [
                'strengths',
                'weaknesses',
                'idealAnswer',
                'spokenFeedback',
                'matchedKeywords',
                'missedKeywords',
                'score',
                'rating',
              ],
            },
          },
        })
      );

      const text = response.text;
      if (!text) {
        throw new HttpError(502, 'The AI returned an empty response while analyzing your answer.');
      }

      const parsed = JSON.parse(text.trim());
      res.json(parsed);
    } catch (err) {
      sendRouteError(res, err, 'Failed to analyze interview answer.');
    }
  });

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
