import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_MODEL = 'gemini-4-hydrogen';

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

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function getModelName(): string {
  const configured = process.env.GEMINI_MODEL?.trim();
  return configured || DEFAULT_MODEL;
}

function resolveFirebaseProjectId(): string | null {
  const fromEnv =
    process.env.FIREBASE_PROJECT_ID?.trim() ||
    process.env.VITE_FIREBASE_PROJECT_ID?.trim();
  if (fromEnv && fromEnv !== 'your-firebase-project-id') {
    return fromEnv;
  }

  const candidatePaths = [
    path.resolve(__dirname, '..', 'firebase-applet-config.json'),
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
  ];

  for (const configPath of candidatePaths) {
    if (fs.existsSync(configPath)) {
      try {
        const raw = fs.readFileSync(configPath, 'utf8');
        const parsed = JSON.parse(raw) as { projectId?: string };
        if (parsed.projectId && parsed.projectId !== 'remixed-project-id') {
          return parsed.projectId;
        }
      } catch {
        // Ignore malformed fallback file and rely on env vars
      }
    }
  }

  return null;
}

const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

interface CachedJwks {
  keys: Map<string, crypto.KeyObject>;
  expiresAt: number;
}

let jwksCache: CachedJwks | null = null;

async function fetchFirebasePublicKeys(
  forceRefresh = false
): Promise<Map<string, crypto.KeyObject>> {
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

export async function verifyAuthorizationHeader(
  authHeader: string | undefined
): Promise<{ uid: string; email?: string }> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new HttpError(401, 'Please sign in with Google to use the interview coach.');
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new HttpError(401, 'Please sign in with Google to use the interview coach.');
  }

  const projectId = resolveFirebaseProjectId();
  if (!projectId) {
    throw new HttpError(
      500,
      'Firebase project ID is not configured on the server. Set FIREBASE_PROJECT_ID (or VITE_FIREBASE_PROJECT_ID) in your environment variables.'
    );
  }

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
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    payload.aud !== projectId ||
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

let cachedAiClient: GoogleGenAI | null = null;
let cachedApiKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'PLACEHOLDER_API_KEY' || apiKey === 'your-gemini-api-key') {
    throw new HttpError(
      500,
      'Gemini API key is not configured. Please set GEMINI_API_KEY in your environment variables (or Settings > Secrets).'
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

export function formatApiError(
  err: unknown,
  fallbackMessage: string
): { status: number; body: { error: string } } {
  if (err instanceof HttpError) {
    return { status: err.status, body: { error: err.message } };
  }

  const status = getUpstreamErrorStatus(err);
  const rawMessage = err instanceof Error ? err.message : fallbackMessage;
  console.error('[API Error]', status, rawMessage);

  if (
    status === 403 ||
    rawMessage.includes('API_KEY_INVALID') ||
    rawMessage.includes('PERMISSION_DENIED')
  ) {
    return {
      status: status === 400 ? 400 : 403,
      body: {
        error:
          'Unable to authenticate with the Gemini API. Please check your GEMINI_API_KEY configuration.',
      },
    };
  }

  if (status === 429 || rawMessage.includes('RESOURCE_EXHAUSTED')) {
    return {
      status: 429,
      body: {
        error: 'The AI service is temporarily rate-limited. Please wait a moment and try again.',
      },
    };
  }

  return {
    status: status >= 400 && status < 600 ? status : 500,
    body: { error: fallbackMessage },
  };
}

function validateString(
  value: unknown,
  fieldName: string,
  minLen: number,
  maxLen: number
): string {
  if (typeof value !== 'string') {
    throw new HttpError(400, `${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) {
    throw new HttpError(
      400,
      `${fieldName} must be between ${minLen} and ${maxLen} characters.`
    );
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

function getThinkingConfig(model: string) {
  if (model.startsWith('gemini-4-') || model.startsWith('gemini-3')) {
    return { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } };
  }
  return {};
}

export async function handleParseJd(body: Record<string, unknown> | undefined) {
  const jd = validateString(body?.jd, 'Job description', 1, 20_000);
  const ai = getGeminiClient();
  const model = getModelName();

  const prompt = `Parse the following job description. Extract the specific job title, key skills, and responsibilities. Return the result as a JSON object with three keys: "jobTitle", "skills", and "responsibilities".

Job Description:
---
${jd}
---
`;

  const response = await withRetry(() =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        ...getThinkingConfig(model),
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
    throw new HttpError(
      502,
      'The AI returned an empty response while parsing the job description.'
    );
  }

  return JSON.parse(text.trim());
}

export async function handleGenerateQuestions(body: Record<string, unknown> | undefined) {
  const jobDetailsInput = body?.jobDetails as Record<string, unknown> | undefined;
  if (!jobDetailsInput || typeof jobDetailsInput !== 'object') {
    throw new HttpError(400, 'jobDetails is required.');
  }

  const jobTitle = validateString(jobDetailsInput.jobTitle, 'jobTitle', 1, 300);
  const skills = validateStringArray(jobDetailsInput.skills ?? [], 'skills', 50, 120);
  const interviewType = validateString(body?.interviewType, 'interviewType', 1, 64);
  const difficulty = validateString(body?.difficulty, 'difficulty', 1, 32);
  const language = validateString(body?.language, 'language', 1, 32);
  const customQuestionTexts = validateStringArray(
    body?.customQuestionTexts ?? [],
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
  const model = getModelName();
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
      model,
      contents: prompt,
      config: {
        ...getThinkingConfig(model),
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
    throw new HttpError(
      502,
      'The AI returned an empty response while generating questions.'
    );
  }

  const parsed = JSON.parse(text.trim()) as { questions?: unknown[] };
  if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    throw new HttpError(502, 'The AI failed to generate interview questions.');
  }

  return { questions: parsed.questions };
}

export async function handleAnalyzeAnswer(body: Record<string, unknown> | undefined) {
  const question = validateString(body?.question, 'question', 1, 2000);
  const answer = validateString(body?.answer, 'answer', 1, 10_000);
  const keywords = validateStringArray(body?.keywords ?? [], 'keywords', 30, 120);
  const language = validateString(body?.language, 'language', 1, 32);

  if (!ALLOWED_LANGUAGES.has(language)) {
    throw new HttpError(400, 'Unsupported language.');
  }

  const ai = getGeminiClient();
  const model = getModelName();
  const prompt = `Analyze the candidate's answer to the interview question.

Question: "${question}"
Expected Keywords: ${keywords.length > 0 ? keywords.join(', ') : 'None specified'}
Candidate Answer: "${answer}"
Language: ${language}

Evaluate strengths, weaknesses, matched and missed keywords, provide an ideal response, a concise spokenFeedback summary, and a numeric score (0-10) with rating ('Beginner', 'Intermediate', or 'Advanced').
Ensure all text feedback is in ${language}.`;

  const response = await withRetry(() =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        ...getThinkingConfig(model),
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
            rating: {
              type: Type.STRING,
              enum: ['Beginner', 'Intermediate', 'Advanced'],
            },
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
    throw new HttpError(
      502,
      'The AI returned an empty response while analyzing your answer.'
    );
  }

  return JSON.parse(text.trim());
}
