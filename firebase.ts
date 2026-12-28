// Firebase Configuration & Initialization
// All credentials are loaded strictly from Vite environment variables (.env).
// Uses Firebase Realtime Database (`firebase/database`) + safe Analytics initialization.

import { initializeApp, getApps, getApp, FirebaseApp } from 'firebase/app';
import { getDatabase, Database } from 'firebase/database';
import { getAnalytics, isSupported, Analytics } from 'firebase/analytics';

const env = (import.meta as any).env || {};

const firebaseConfig = {
  apiKey: (env.VITE_FIREBASE_API_KEY || '').trim(),
  authDomain: (env.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
  databaseURL: (env.VITE_FIREBASE_DATABASE_URL || '').trim(),
  projectId: (env.VITE_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (env.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (env.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (env.VITE_FIREBASE_APP_ID || '').trim(),
  measurementId: (env.VITE_FIREBASE_MEASUREMENT_ID || '').trim(),
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.databaseURL
);

// Initialize Firebase app safely (singleton guard against HMR double-init)
export const firebaseApp: FirebaseApp | null = isFirebaseConfigured
  ? getApps().length > 0
    ? getApp()
    : initializeApp(firebaseConfig)
  : null;

// Initialize Firebase Realtime Database safely
export const db: Database | null = firebaseApp ? getDatabase(firebaseApp) : null;

// Warn once if env vars are missing so the app gracefully stays in localStorage cache mode
if (!isFirebaseConfigured && typeof window !== 'undefined') {
  console.warn(
    '[Firebase] Missing VITE_FIREBASE_* environment variables in .env. Using localStorage cache fallback.'
  );
}

// Initialize Analytics safely (avoids runtime errors in blocked/unsupported environments)
let analyticsInstance: Analytics | null = null;
if (typeof window !== 'undefined' && firebaseApp && firebaseConfig.measurementId) {
  isSupported()
    .then((supported) => {
      if (supported && firebaseApp) {
        analyticsInstance = getAnalytics(firebaseApp);
      }
    })
    .catch(() => {
      // Analytics is optional; ignore if blocked by ad-blocker or browser policy
    });
}

export function getFirebaseAnalytics(): Analytics | null {
  return analyticsInstance;
}

/**
 * Sanitizes a key so it is valid in Firebase Realtime Database paths
 * (RTDB keys cannot contain `.`, `#`, `$`, `[`, `]`, or `/`).
 */
export function sanitizeDbKey(key: string): string {
  return (key || 'default').replace(/[.#$[\]/]/g, '_');
}

/**
 * Recursively strips `undefined` values from an object/array so Realtime Database
 * never throws "contains undefined in property ...".
 */
export function stripUndefined<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefined(item)) as unknown as T;
  }
  if (typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]') {
    const cleaned: Record<string, any> = {};
    Object.entries(value as Record<string, any>).forEach(([k, v]) => {
      if (v !== undefined) {
        cleaned[k] = stripUndefined(v);
      }
    });
    return cleaned as T;
  }
  return value;
}

export const FIREBASE_PATHS = {
  USERS: 'users',
  ADMIN_ENTRIES: 'admin_entries',
  INTERVIEWS: 'interviews',
  ROADMAP_PROGRESS: 'roadmap_progress',
  PRACTICED_QUESTIONS: 'practiced_questions',
} as const;
