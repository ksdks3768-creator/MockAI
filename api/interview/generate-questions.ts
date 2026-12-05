import {
  formatApiError,
  handleGenerateQuestions,
  verifyAuthorizationHeader,
} from '../../server/interviewService.ts';

interface VercelReq {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface VercelRes {
  status(code: number): VercelRes;
  json(body: unknown): void;
}

export default async function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  try {
    const authHeader =
      typeof req.headers.authorization === 'string'
        ? req.headers.authorization
        : undefined;
    await verifyAuthorizationHeader(authHeader);

    const body =
      typeof req.body === 'string'
        ? (JSON.parse(req.body) as Record<string, unknown>)
        : (req.body as Record<string, unknown> | undefined);

    const result = await handleGenerateQuestions(body);
    res.status(200).json(result);
  } catch (err) {
    const formatted = formatApiError(err, 'Failed to generate interview questions.');
    res.status(formatted.status).json(formatted.body);
  }
}
