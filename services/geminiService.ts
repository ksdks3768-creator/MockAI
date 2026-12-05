import {
  JobDetails,
  InterviewQuestion,
  AnswerFeedback,
  InterviewType,
  InterviewDifficulty,
  SupportedLanguage,
} from '../types';
import { auth } from './firebase';

async function postInterviewApi<TResponse>(
  endpoint: string,
  payload: Record<string, unknown>
): Promise<TResponse> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Please sign in with Google to continue.');
  }

  const idToken = await currentUser.getIdToken();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
        ? data.error
        : `Request failed with status ${response.status}.`;
    throw new Error(message);
  }

  return data as TResponse;
}

export const parseJobDescription = async (jd: string): Promise<JobDetails> => {
  return postInterviewApi<JobDetails>('/api/interview/parse-jd', { jd });
};

export const generateQuestions = async (
  jobDetails: JobDetails,
  interviewType: InterviewType,
  difficulty: InterviewDifficulty,
  language: SupportedLanguage,
  customQuestionTexts: string[] = []
): Promise<InterviewQuestion[]> => {
  const data = await postInterviewApi<{ questions: InterviewQuestion[] }>(
    '/api/interview/generate-questions',
    {
      jobDetails,
      interviewType,
      difficulty,
      language,
      customQuestionTexts,
    }
  );
  return data.questions;
};

export const analyzeAnswer = async (
  question: string,
  answer: string,
  keywords: string[],
  language: SupportedLanguage
): Promise<AnswerFeedback> => {
  return postInterviewApi<AnswerFeedback>('/api/interview/analyze-answer', {
    question,
    answer,
    keywords,
    language,
  });
};