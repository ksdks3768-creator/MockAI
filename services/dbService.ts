import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  InterviewDifficulty,
  InterviewResult,
  InterviewType,
  SavedInterviewSession,
  SupportedLanguage,
  User,
} from '../types';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

const MAX_ID_LENGTH = 128;
const MAX_NAME_LENGTH = 120;
const MAX_EMAIL_LENGTH = 254;
const MAX_PICTURE_LENGTH = 2048;
const MAX_DATE_LENGTH = 64;
const MAX_JOB_TITLE_LENGTH = 200;
const MAX_RESULTS_LENGTH = 30;
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, MAX_ID_LENGTH);
  if (!cleaned || !ID_PATTERN.test(cleaned)) {
    return `id_${Date.now()}`;
  }
  return cleaned;
}

function clampString(value: string, maxLength: number, fallback = ''): string {
  const trimmed = value.trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLength);
}

function sanitizeResults(results: InterviewResult[]): InterviewResult[] {
  return results.slice(0, MAX_RESULTS_LENGTH).map((item) => {
    const cleanItem: InterviewResult = {
      question: {
        question: String(item.question?.question ?? '').slice(0, 2000),
        persona: String(item.question?.persona ?? 'Interviewer').slice(0, 200),
        keywords: Array.isArray(item.question?.keywords)
          ? item.question.keywords.slice(0, 20).map((k) => String(k).slice(0, 100))
          : [],
      },
      answer: String(item.answer ?? '').slice(0, 10000),
      feedback: {
        strengths: Array.isArray(item.feedback?.strengths)
          ? item.feedback.strengths.slice(0, 15).map((s) => String(s).slice(0, 500))
          : [],
        weaknesses: Array.isArray(item.feedback?.weaknesses)
          ? item.feedback.weaknesses.slice(0, 15).map((w) => String(w).slice(0, 500))
          : [],
        idealAnswer: String(item.feedback?.idealAnswer ?? '').slice(0, 5000),
        spokenFeedback: String(item.feedback?.spokenFeedback ?? '').slice(0, 2000),
        score: Number.isFinite(item.feedback?.score) ? item.feedback.score : 0,
        rating:
          item.feedback?.rating === 'Beginner' ||
          item.feedback?.rating === 'Intermediate' ||
          item.feedback?.rating === 'Advanced'
            ? item.feedback.rating
            : 'Beginner',
        matchedKeywords: Array.isArray(item.feedback?.matchedKeywords)
          ? item.feedback.matchedKeywords.slice(0, 20).map((k) => String(k).slice(0, 100))
          : [],
        missedKeywords: Array.isArray(item.feedback?.missedKeywords)
          ? item.feedback.missedKeywords.slice(0, 20).map((k) => String(k).slice(0, 100))
          : [],
      },
    };
    if (typeof item.isSkipped === 'boolean') {
      cleanItem.isSkipped = item.isSkipped;
    }
    return cleanItem;
  });
}

class DBService {
  async syncUserProfile(firebaseUser: FirebaseUser): Promise<User> {
    const uid = firebaseUser.uid;
    const path = `users/${uid}`;
    const userRef = doc(db, 'users', uid);

    const email = clampString(firebaseUser.email || '', MAX_EMAIL_LENGTH);
    const defaultName = email ? email.split('@')[0] : 'Interview Candidate';
    const name = clampString(firebaseUser.displayName || defaultName, MAX_NAME_LENGTH, 'Interview Candidate');
    const picture = (firebaseUser.photoURL || '').slice(0, MAX_PICTURE_LENGTH);

    let snap;
    try {
      snap = await getDoc(userRef);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (!snap.exists()) {
      try {
        await setDoc(userRef, {
          uid,
          name,
          email,
          picture,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    } else {
      const existingData = snap.data();
      if (existingData.name !== name || existingData.picture !== picture) {
        try {
          await updateDoc(userRef, {
            name,
            picture,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
      }
    }

    return {
      id: uid,
      name,
      email,
      picture,
    };
  }

  async saveSession(session: SavedInterviewSession): Promise<void> {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      throw new Error('You must be signed in with Google to save interview sessions.');
    }

    const sessionId = sanitizeId(session.id || `session_${Date.now()}`);
    const path = `users/${uid}/sessions/${sessionId}`;
    const sessionRef = doc(db, 'users', uid, 'sessions', sessionId);

    const validInterviewTypes = Object.values(InterviewType);
    const validDifficulties = Object.values(InterviewDifficulty);
    const validLanguages = Object.values(SupportedLanguage);

    const payload = {
      id: sessionId,
      userId: uid,
      date: clampString(session.date || new Date().toISOString(), MAX_DATE_LENGTH, new Date().toISOString()),
      jobTitle: clampString(session.jobTitle || 'Mock Interview', MAX_JOB_TITLE_LENGTH, 'Mock Interview'),
      interviewType: validInterviewTypes.includes(session.interviewType)
        ? session.interviewType
        : InterviewType.TECHNICAL,
      difficulty: validDifficulties.includes(session.difficulty)
        ? session.difficulty
        : InterviewDifficulty.MEDIUM,
      language: validLanguages.includes(session.language)
        ? session.language
        : SupportedLanguage.ENGLISH,
      results: sanitizeResults(session.results || []),
      createdAt: serverTimestamp(),
    };

    try {
      await setDoc(sessionRef, payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }
  }

  async getSessions(userId: string): Promise<SavedInterviewSession[]> {
    const uid = auth.currentUser?.uid;
    if (!uid || uid !== userId) return [];

    const path = `users/${uid}/sessions`;
    try {
      const q = query(
        collection(db, 'users', uid, 'sessions'),
        where('userId', '==', uid),
        limit(50)
      );
      const snapshot = await getDocs(q);
      const sessions: SavedInterviewSession[] = snapshot.docs.map((docSnap) => {
        const data = docSnap.data();
        return {
          id: data.id || docSnap.id,
          userId: data.userId,
          date: data.date,
          jobTitle: data.jobTitle,
          interviewType: data.interviewType as InterviewType,
          difficulty: data.difficulty as InterviewDifficulty,
          language: data.language as SupportedLanguage,
          results: Array.isArray(data.results) ? (data.results as InterviewResult[]) : [],
        };
      });
      return sessions.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  }

  async deleteSession(userId: string, sessionId: string): Promise<void> {
    const uid = auth.currentUser?.uid;
    if (!uid || uid !== userId) return;

    const cleanId = sanitizeId(sessionId);
    const path = `users/${uid}/sessions/${cleanId}`;
    try {
      await deleteDoc(doc(db, 'users', uid, 'sessions', cleanId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }
}

export const dbService = new DBService();
