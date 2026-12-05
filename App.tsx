import React, { useState, useCallback, useEffect, useRef } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  AppState,
  InterviewType,
  InterviewQuestion,
  InterviewResult,
  InterviewDifficulty,
  JobDetails,
  SavedInterviewSession,
  SupportedLanguage,
  User,
} from './types';
import * as geminiService from './services/geminiService';
import { auth, isFirebaseConfigured, signOutFromGoogle } from './services/firebase';
import { dbService } from './services/dbService';
import SetupScreen from './components/SetupScreen';
import InterviewScreen from './components/InterviewScreen';
import ProgressReportModal from './components/ProgressReportModal';
import CompletionScreen from './components/CompletionScreen';
import Sidebar from './components/Sidebar';
import DashboardScreen from './components/DashboardScreen';
import HistoryScreen from './components/HistoryScreen';
import AuthScreen from './components/AuthScreen';

const App: React.FC = () => {
  const [appState, setAppState] = useState<AppState>(AppState.AUTH);
  const [authReady, setAuthReady] = useState(false);
  const [authSyncError, setAuthSyncError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [questions, setQuestions] = useState<InterviewQuestion[]>([]);
  const [results, setResults] = useState<InterviewResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sessions, setSessions] = useState<SavedInterviewSession[]>([]);
  const [sessionForReport, setSessionForReport] = useState<InterviewResult[] | null>(null);

  const [jobDetails, setJobDetails] = useState<JobDetails | null>(null);
  const [interviewType, setInterviewType] = useState<InterviewType | null>(null);
  const [interviewDifficulty, setInterviewDifficulty] = useState<InterviewDifficulty | null>(null);
  const [interviewLanguage, setInterviewLanguage] = useState<SupportedLanguage>(SupportedLanguage.ENGLISH);

  const currentSessionIdRef = useRef<string | null>(null);
  const sessionSavedRef = useRef<boolean>(false);

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) {
      setAuthReady(true);
      return;
    }

    let active = true;

    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      if (!active) return;

      if (!firebaseUser) {
        setUser(null);
        setSessions([]);
        setAppState(AppState.AUTH);
        setAuthReady(true);
        return;
      }

      setAuthSyncError(null);
      try {
        const syncedUser = await dbService.syncUserProfile(firebaseUser);
        if (!active) return;
        setUser(syncedUser);

        const history = await dbService.getSessions(syncedUser.id);
        if (!active) return;
        setSessions(history);

        setAppState((prev) => (prev === AppState.AUTH ? AppState.DASHBOARD : prev));
      } catch (err) {
        console.error('Failed to sync Google account with Firestore:', err);
        await signOutFromGoogle().catch(() => {});
        if (!active) return;
        setAuthSyncError('Signed in, but could not sync your account data. Please try again.');
        setUser(null);
        setSessions([]);
        setAppState(AppState.AUTH);
      } finally {
        if (active) {
          setAuthReady(true);
        }
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const handleLogout = async () => {
    try {
      await signOutFromGoogle();
    } catch (err) {
      console.error('Failed to sign out:', err);
    }
  };

  const handleStartInterview = useCallback(
    async (
      jd: string,
      type: InterviewType,
      difficulty: InterviewDifficulty,
      language: SupportedLanguage,
      customQuestions: string[]
    ) => {
      setAppState(AppState.GENERATING);
      setError(null);
      setInterviewType(type);
      setInterviewDifficulty(difficulty);
      setInterviewLanguage(language);
      currentSessionIdRef.current = `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      sessionSavedRef.current = false;

      try {
        const details = await geminiService.parseJobDescription(jd);
        setJobDetails(details);
        const generatedQuestions = await geminiService.generateQuestions(
          details,
          type,
          difficulty,
          language,
          customQuestions
        );
        if (generatedQuestions && generatedQuestions.length > 0) {
          setQuestions(generatedQuestions);
          setResults([]);
          setAppState(AppState.INTERVIEW);
        } else {
          throw new Error('The AI failed to generate questions.');
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Setting up failed.');
        setAppState(AppState.SETUP);
      }
    },
    []
  );

  const saveSession = useCallback(
    async (sessionResults: InterviewResult[]) => {
      if (sessionSavedRef.current) return;
      if (user && jobDetails && interviewType && interviewDifficulty) {
        sessionSavedRef.current = true;
        const sessionId =
          currentSessionIdRef.current || `session_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
        const newSession: SavedInterviewSession = {
          id: sessionId,
          userId: user.id,
          date: new Date().toISOString(),
          jobTitle: jobDetails.jobTitle,
          interviewType,
          difficulty: interviewDifficulty,
          language: interviewLanguage,
          results: sessionResults,
        };

        try {
          await dbService.saveSession(newSession);
          const updated = await dbService.getSessions(user.id);
          setSessions(updated);
        } catch (err) {
          sessionSavedRef.current = false;
          console.error('Failed to save interview session:', err);
        }
      }
    },
    [user, jobDetails, interviewType, interviewDifficulty, interviewLanguage]
  );

  useEffect(() => {
    if (appState === AppState.COMPLETE && results.length > 0 && !sessionSavedRef.current) {
      saveSession(results);
    }
  }, [appState, results, saveSession]);

  const deleteSession = async (id: string) => {
    if (!user) return;
    try {
      await dbService.deleteSession(user.id, id);
      const updated = await dbService.getSessions(user.id);
      setSessions(updated);
    } catch (err) {
      console.error('Failed to delete session:', err);
    }
  };

  const isInterviewActive =
    appState === AppState.INTERVIEW ||
    appState === AppState.ANALYZING ||
    appState === AppState.FEEDBACK ||
    appState === AppState.GENERATING;

  const handleNavigate = (state: AppState) => {
    if (isInterviewActive) return;
    setAppState(state);
    setError(null);
  };

  const renderCurrentPage = () => {
    if (!authReady || !user || appState === AppState.AUTH) {
      return <AuthScreen isCheckingAuth={!authReady} externalError={authSyncError} />;
    }

    switch (appState) {
      case AppState.DASHBOARD:
        return (
          <DashboardScreen
            sessions={sessions}
            onStartNew={() => setAppState(AppState.SETUP)}
            onViewHistory={() => setAppState(AppState.HISTORY)}
          />
        );
      case AppState.HISTORY:
        return (
          <HistoryScreen
            sessions={sessions}
            onViewSession={setSessionForReport}
            onDeleteSession={deleteSession}
          />
        );
      case AppState.SETUP:
      case AppState.GENERATING:
        return (
          <SetupScreen
            onStart={handleStartInterview}
            isLoading={appState === AppState.GENERATING}
            onViewPastSession={setSessionForReport}
            error={error}
          />
        );
      case AppState.INTERVIEW:
      case AppState.ANALYZING:
      case AppState.FEEDBACK:
        return (
          <InterviewScreen
            questions={questions}
            language={interviewLanguage}
            setResults={(res) => setResults(res)}
            setAppState={setAppState}
          />
        );
      case AppState.COMPLETE:
        return (
          <CompletionScreen
            onReset={() => {
              saveSession(results);
              setAppState(AppState.DASHBOARD);
            }}
            onViewReport={() => setSessionForReport(results)}
            results={results}
            jobTitle={jobDetails?.jobTitle}
          />
        );
      default:
        return (
          <DashboardScreen
            sessions={sessions}
            onStartNew={() => setAppState(AppState.SETUP)}
            onViewHistory={() => setAppState(AppState.HISTORY)}
          />
        );
    }
  };

  const showSidebar = authReady && Boolean(user) && appState !== AppState.AUTH;

  return (
    <div className="h-[100dvh] w-full bg-brand-bg font-sans flex flex-col md:flex-row text-brand-text-dark overflow-hidden overscroll-none">
      {showSidebar && (
        <Sidebar
          currentState={appState}
          onNavigate={handleNavigate}
          isHidden={isInterviewActive || appState === AppState.COMPLETE}
          user={user}
          onLogout={handleLogout}
        />
      )}

      <main className="flex-1 overflow-y-auto relative h-full scroll-smooth">
        {renderCurrentPage()}
      </main>

      {sessionForReport && (
        <ProgressReportModal
          onClose={() => setSessionForReport(null)}
          results={sessionForReport}
        />
      )}
    </div>
  );
};

export default App;
