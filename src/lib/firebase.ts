import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  initializeFirestore,
  memoryLocalCache,
} from 'firebase/firestore';
import { getStorage } from 'firebase/storage';

interface FirebaseWebConfig {
  projectId: string;
  appId: string;
  apiKey: string;
  authDomain: string;
  firestoreDatabaseId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
}

const localConfigModules = import.meta.glob('../../firebase-applet-config.json', {
  eager: true,
}) as Record<string, { default?: FirebaseWebConfig } | FirebaseWebConfig>;

function resolveFirebaseConfig(): FirebaseWebConfig {
  const localEntry = Object.values(localConfigModules)[0];
  const localJson: Partial<FirebaseWebConfig> =
    localEntry && 'default' in localEntry && localEntry.default
      ? localEntry.default
      : ((localEntry as Partial<FirebaseWebConfig> | undefined) ?? {});

  const projectId =
    import.meta.env.VITE_FIREBASE_PROJECT_ID || localJson.projectId || '';
  const apiKey =
    import.meta.env.VITE_FIREBASE_API_KEY || localJson.apiKey || '';
  const authDomain =
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || localJson.authDomain || '';
  const appId =
    import.meta.env.VITE_FIREBASE_APP_ID || localJson.appId || '';
  const storageBucket =
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || localJson.storageBucket || '';
  const messagingSenderId =
    import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ||
    localJson.messagingSenderId ||
    '';
  const firestoreDatabaseId =
    import.meta.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
    localJson.firestoreDatabaseId ||
    '';

  if (!projectId || !apiKey) {
    throw new Error(
      'Firebase configuration is missing. Set VITE_FIREBASE_* environment variables or provide firebase-applet-config.json.'
    );
  }

  return {
    projectId,
    apiKey,
    authDomain,
    appId,
    storageBucket,
    messagingSenderId,
    firestoreDatabaseId,
  };
}

const firebaseConfig = resolveFirebaseConfig();

export const ADMIN_EMAIL = 'muhammadsufiyanmalik08@gmail.com';
export const QUOTA_COOLDOWN_KEY = 'dmc_firestore_quota_cooldown_until_v1';

const app = initializeApp(firebaseConfig);

// Use strictly in-memory Firestore cache to avoid persistent IndexedDB write-queue replays
export const db = firebaseConfig.firestoreDatabaseId
  ? initializeFirestore(
      app,
      { localCache: memoryLocalCache() },
      firebaseConfig.firestoreDatabaseId
    )
  : initializeFirestore(app, { localCache: memoryLocalCache() });

export const auth = getAuth(app);
export const storage = getStorage(app);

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
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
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

export function isVerifiedAdminUser(user: User | null): boolean {
  if (!user) return false;
  return (
    user.emailVerified === true &&
    (user.email || '').trim().toLowerCase() === ADMIN_EMAIL
  );
}

export async function signInAdminWithGoogle(): Promise<User> {
  const result = await signInWithPopup(auth, googleProvider);
  return result.user;
}

export async function signOutAdmin(): Promise<void> {
  await signOut(auth);
}

let connectionTested = false;

export async function testConnection(): Promise<void> {
  if (connectionTested) return;
  connectionTested = true;

  try {
    const cooldownRaw = localStorage.getItem(QUOTA_COOLDOWN_KEY);
    if (cooldownRaw && Number(cooldownRaw) > Date.now()) {
      return;
    }
  } catch {
    // Ignore storage errors
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

testConnection();
