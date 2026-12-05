import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type Auth,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDocFromServer,
  type Firestore,
} from 'firebase/firestore';

interface FirebaseRuntimeConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  measurementId?: string;
  firestoreDatabaseId?: string;
}

// Optional fallback to firebase-applet-config.json when present (e.g., AI Studio hosting)
const fallbackModules = import.meta.glob<{ default?: FirebaseRuntimeConfig }>(
  '../firebase-applet-config.json',
  { eager: true }
);
const fallbackConfig: FirebaseRuntimeConfig =
  Object.values(fallbackModules)[0]?.default ?? {};

function cleanEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.startsWith('your-')) return undefined;
  return trimmed;
}

const envConfig: FirebaseRuntimeConfig = {
  apiKey: cleanEnvValue(import.meta.env.VITE_FIREBASE_API_KEY),
  authDomain: cleanEnvValue(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN),
  projectId: cleanEnvValue(import.meta.env.VITE_FIREBASE_PROJECT_ID),
  storageBucket: cleanEnvValue(import.meta.env.VITE_FIREBASE_STORAGE_BUCKET),
  messagingSenderId: cleanEnvValue(import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID),
  appId: cleanEnvValue(import.meta.env.VITE_FIREBASE_APP_ID),
  measurementId: cleanEnvValue(import.meta.env.VITE_FIREBASE_MEASUREMENT_ID),
  firestoreDatabaseId: cleanEnvValue(import.meta.env.VITE_FIREBASE_DATABASE_ID),
};

const hasEnvFirebaseConfig = Boolean(
  envConfig.apiKey && envConfig.authDomain && envConfig.projectId && envConfig.appId
);

const resolvedConfig: FirebaseRuntimeConfig = hasEnvFirebaseConfig
  ? envConfig
  : {
      apiKey: envConfig.apiKey || fallbackConfig.apiKey,
      authDomain: envConfig.authDomain || fallbackConfig.authDomain,
      projectId: envConfig.projectId || fallbackConfig.projectId,
      storageBucket: envConfig.storageBucket || fallbackConfig.storageBucket,
      messagingSenderId:
        envConfig.messagingSenderId || fallbackConfig.messagingSenderId,
      appId: envConfig.appId || fallbackConfig.appId,
      measurementId: envConfig.measurementId || fallbackConfig.measurementId,
      firestoreDatabaseId:
        envConfig.firestoreDatabaseId || fallbackConfig.firestoreDatabaseId,
    };

export const isFirebaseConfigured = Boolean(
  resolvedConfig.apiKey &&
    resolvedConfig.authDomain &&
    resolvedConfig.projectId &&
    resolvedConfig.appId &&
    resolvedConfig.projectId !== 'remixed-project-id'
);

let appInstance: FirebaseApp | null = null;
let dbInstance: Firestore | null = null;
let authInstance: Auth | null = null;

if (isFirebaseConfigured) {
  appInstance = initializeApp({
    apiKey: resolvedConfig.apiKey,
    authDomain: resolvedConfig.authDomain,
    projectId: resolvedConfig.projectId,
    storageBucket: resolvedConfig.storageBucket,
    messagingSenderId: resolvedConfig.messagingSenderId,
    appId: resolvedConfig.appId,
    ...(resolvedConfig.measurementId
      ? { measurementId: resolvedConfig.measurementId }
      : {}),
  });

  const databaseId = resolvedConfig.firestoreDatabaseId;
  dbInstance =
    databaseId && databaseId !== '(default)'
      ? getFirestore(appInstance, databaseId)
      : getFirestore(appInstance);

  authInstance = getAuth(appInstance);
}

export const db = dbInstance as Firestore;
export const auth = authInstance as Auth;

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: authInstance?.currentUser?.uid,
      email: authInstance?.currentUser?.email,
      emailVerified: authInstance?.currentUser?.emailVerified,
      isAnonymous: authInstance?.currentUser?.isAnonymous,
      tenantId: authInstance?.currentUser?.tenantId,
      providerInfo:
        authInstance?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  if (!dbInstance) return;
  try {
    await getDocFromServer(doc(dbInstance, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();

export async function signInWithGoogle(): Promise<FirebaseUser> {
  if (!authInstance) {
    throw new Error(
      'Firebase is not configured. Copy .env.example to .env.local and add your VITE_FIREBASE_* keys.'
    );
  }
  const credential = await signInWithPopup(authInstance, googleProvider);
  return credential.user;
}

export async function signOutFromGoogle(): Promise<void> {
  if (!authInstance) return;
  await signOut(authInstance);
}
