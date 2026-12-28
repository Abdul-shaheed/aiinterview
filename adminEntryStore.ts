// Admin-Only User Entry Store (Firebase Realtime Database + localStorage cache/fallback)
// Syncs all student login and interview entries to RTDB path `admin_entries/{entryId}`
// while keeping synchronous local cache writes so existing callers remain fast and error-free.

import { ref, set, update, remove, get, onValue } from 'firebase/database';
import { db, FIREBASE_PATHS, sanitizeDbKey, stripUndefined } from './firebase';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  targetRole: string;
  studentId: string;
  collegeName: string;
  department?: string;
  semester?: string;
  avatar?: string;
  createdAt: string;
  lastLoginAt: string;
}

export interface UserEntryRecord {
  id: string;
  userId: string;
  fullName: string;
  usn: string;
  collegeName: string;
  email: string;
  targetRole: string;
  interviewMode?: string;
  company?: string;
  difficulty?: string;
  status: 'LOGGED_IN' | 'IN_INTERVIEW' | 'COMPLETED';
  score?: number;
  duration?: string;
  loginTimestamp: string;
  interviewTimestamp?: string;
}

const ENTRIES_STORAGE_KEY = 'interva_admin_user_entries_v1';
const LEGACY_PURGE_FLAG = 'interva_legacy_db_purged_v1';

const LEGACY_LOCALSTORAGE_KEYS = [
  'interva_localdb_users_fallback',
  'interva_localdb_sessions_fallback',
  'interva_localdb_interviews_fallback',
  'interva_localdb_logins_fallback',
  'interva_localdb_entries_fallback',
  'ai_interview_active_session_token',
];

export function generateEntryId(prefix: string = 'entry'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
}

// One-time cleanup of all previous IndexedDB/localStorage database artifacts
export function purgeLegacyDatabases(): void {
  if (typeof window === 'undefined') return;
  try {
    if (localStorage.getItem(LEGACY_PURGE_FLAG)) return;
    LEGACY_LOCALSTORAGE_KEYS.forEach((key) => {
      try {
        localStorage.removeItem(key);
      } catch {
        // ignore
      }
    });
    if (window.indexedDB && typeof window.indexedDB.deleteDatabase === 'function') {
      try {
        window.indexedDB.deleteDatabase('IntervaAI_LocalDB');
      } catch {
        // ignore
      }
    }
    localStorage.setItem(LEGACY_PURGE_FLAG, '1');
  } catch {
    // ignore
  }
}

function sortEntries(entries: UserEntryRecord[]): UserEntryRecord[] {
  return [...entries].sort(
    (a, b) => new Date(b.loginTimestamp).getTime() - new Date(a.loginTimestamp).getTime()
  );
}

function readEntries(): UserEntryRecord[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(ENTRIES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeEntries(entries: UserEntryRecord[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(ENTRIES_STORAGE_KEY, JSON.stringify(entries));
  } catch (err) {
    console.warn('[AdminEntryStore] Failed to write entries cache:', err);
  }
}

function snapshotToEntries(rawVal: unknown): UserEntryRecord[] {
  if (!rawVal || typeof rawVal !== 'object') return [];
  const entries: UserEntryRecord[] = [];
  Object.entries(rawVal as Record<string, UserEntryRecord>).forEach(([key, val]) => {
    if (val && typeof val === 'object') {
      entries.push({ ...val, id: val.id || key });
    }
  });
  return sortEntries(entries);
}

async function syncEntryToRTDB(entry: UserEntryRecord): Promise<void> {
  if (!db) return;
  try {
    const entryRef = ref(db, `${FIREBASE_PATHS.ADMIN_ENTRIES}/${sanitizeDbKey(entry.id)}`);
    await set(entryRef, stripUndefined(entry));
  } catch (err) {
    console.warn('[AdminEntryStore] Realtime DB sync failed (cached locally):', err);
  }
}

export const adminEntryStore = {
  recordLoginEntry(user: UserProfile): UserEntryRecord {
    const entry: UserEntryRecord = {
      id: generateEntryId('entry'),
      userId: user.id,
      fullName: user.fullName,
      usn: user.studentId,
      collegeName: user.collegeName,
      email: user.email,
      targetRole: user.targetRole || 'Software Engineer',
      status: 'LOGGED_IN',
      loginTimestamp: new Date().toISOString(),
    };
    const current = readEntries();
    writeEntries([entry, ...current]);
    void syncEntryToRTDB(entry);
    return entry;
  },

  recordInterviewStart(
    user: UserProfile | null,
    details: {
      targetRole: string;
      interviewMode: string;
      company: string;
      difficulty: string;
    }
  ): UserEntryRecord {
    const current = readEntries();
    const now = new Date().toISOString();

    // Update the user's latest LOGGED_IN entry if present, otherwise insert a new entry
    const latestIdx = user
      ? current.findIndex((e) => e.userId === user.id && e.status === 'LOGGED_IN')
      : -1;

    if (latestIdx !== -1) {
      const updated: UserEntryRecord = {
        ...current[latestIdx],
        targetRole: details.targetRole,
        interviewMode: details.interviewMode,
        company: details.company,
        difficulty: details.difficulty,
        status: 'IN_INTERVIEW',
        interviewTimestamp: now,
      };
      const next = [...current];
      next[latestIdx] = updated;
      writeEntries(next);
      void syncEntryToRTDB(updated);
      return updated;
    }

    const entry: UserEntryRecord = {
      id: generateEntryId('entry'),
      userId: user?.id || 'guest_student',
      fullName: user?.fullName || 'Student Candidate',
      usn: user?.studentId || 'N/A',
      collegeName: user?.collegeName || 'N/A',
      email: user?.email || 'student@interva.ai',
      targetRole: details.targetRole,
      interviewMode: details.interviewMode,
      company: details.company,
      difficulty: details.difficulty,
      status: 'IN_INTERVIEW',
      loginTimestamp: user?.lastLoginAt || now,
      interviewTimestamp: now,
    };
    writeEntries([entry, ...current]);
    void syncEntryToRTDB(entry);
    return entry;
  },

  recordInterviewComplete(entryId: string, score: number, duration: string): void {
    const finalDuration = duration || '8 mins';
    const current = readEntries();
    const next = current.map((e) =>
      e.id === entryId
        ? { ...e, status: 'COMPLETED' as const, score, duration: finalDuration }
        : e
    );
    writeEntries(next);

    if (!db) return;
    const entryRef = ref(db, `${FIREBASE_PATHS.ADMIN_ENTRIES}/${sanitizeDbKey(entryId)}`);
    update(entryRef, {
      status: 'COMPLETED',
      score,
      duration: finalDuration,
    }).catch((err) => {
      const matched = next.find((e) => e.id === entryId);
      if (matched) {
        void syncEntryToRTDB(matched);
      } else {
        console.warn('[AdminEntryStore] Realtime DB completion update failed:', err);
      }
    });
  },

  getAllEntries(): UserEntryRecord[] {
    return sortEntries(readEntries());
  },

  async fetchEntriesFromDatabase(): Promise<UserEntryRecord[]> {
    if (!db) return this.getAllEntries();
    try {
      const listRef = ref(db, FIREBASE_PATHS.ADMIN_ENTRIES);
      const snapshot = await get(listRef);
      const remoteEntries = snapshot.exists() ? snapshotToEntries(snapshot.val()) : [];
      writeEntries(remoteEntries);
      return remoteEntries;
    } catch (err) {
      console.warn('[AdminEntryStore] Failed to fetch from Realtime DB, using local cache:', err);
      return this.getAllEntries();
    }
  },

  subscribeEntries(
    onUpdate: (entries: UserEntryRecord[]) => void,
    onError?: (err: unknown) => void
  ): () => void {
    if (!db) {
      onError?.(new Error('Firebase Realtime Database is not configured in .env'));
      return () => {};
    }
    const listRef = ref(db, FIREBASE_PATHS.ADMIN_ENTRIES);
    return onValue(
      listRef,
      (snapshot) => {
        const remoteEntries = snapshot.exists() ? snapshotToEntries(snapshot.val()) : [];
        writeEntries(remoteEntries);
        onUpdate(remoteEntries);
      },
      (err) => {
        console.warn('[AdminEntryStore] Realtime DB listener error:', err);
        onError?.(err);
      }
    );
  },

  deleteEntry(id: string): void {
    const current = readEntries();
    writeEntries(current.filter((e) => e.id !== id));
    if (!db) return;
    void remove(ref(db, `${FIREBASE_PATHS.ADMIN_ENTRIES}/${sanitizeDbKey(id)}`)).catch((err) => {
      console.warn('[AdminEntryStore] Realtime DB delete failed:', err);
    });
  },

  async deleteEntryAsync(id: string): Promise<void> {
    const current = readEntries();
    writeEntries(current.filter((e) => e.id !== id));
    if (!db) return;
    try {
      await remove(ref(db, `${FIREBASE_PATHS.ADMIN_ENTRIES}/${sanitizeDbKey(id)}`));
    } catch (err) {
      console.warn('[AdminEntryStore] Realtime DB delete failed:', err);
    }
  },

  clearAllEntries(): void {
    void this.clearAllEntriesAsync();
  },

  async clearAllEntriesAsync(): Promise<void> {
    writeEntries([]);
    if (!db) return;
    try {
      await remove(ref(db, FIREBASE_PATHS.ADMIN_ENTRIES));
    } catch (err) {
      console.warn('[AdminEntryStore] Realtime DB clear all failed:', err);
    }
  },

  exportCSV(): void {
    if (typeof window === 'undefined') return;
    const entries = this.getAllEntries();
    let csv =
      'Entry ID,Full Name,USN,College Name,Email,Target Role,Interview Mode,Company,Difficulty,Status,Score,Duration,Login Timestamp,Interview Timestamp\n';
    entries.forEach((e) => {
      const scoreVal = typeof e.score === 'number' ? e.score : 'N/A';
      const esc = (v?: string) => `"${(v || 'N/A').replace(/"/g, '""')}"`;
      csv += `${esc(e.id)},${esc(e.fullName)},${esc(e.usn)},${esc(e.collegeName)},${esc(e.email)},${esc(e.targetRole)},${esc(e.interviewMode)},${esc(e.company)},${esc(e.difficulty)},${esc(e.status)},${scoreVal},${esc(e.duration)},${esc(e.loginTimestamp)},${esc(e.interviewTimestamp)}\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `admin_user_entries_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  },
};
