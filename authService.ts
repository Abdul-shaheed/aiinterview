// Authentication Service for AI Interview Simulator (Firebase Realtime Database + localStorage session)
// Manages the active student session, persists user profiles at RTDB path `users/{userId}`,
// and logs login entries to the admin-only RTDB path `admin_entries/{entryId}`.

import { ref, get, set, update } from 'firebase/database';
import { db, FIREBASE_PATHS, sanitizeDbKey, stripUndefined } from './firebase';
import {
  adminEntryStore,
  purgeLegacyDatabases,
  UserProfile,
  generateEntryId,
} from './adminEntryStore';

export type UserRecord = UserProfile;

export interface DirectStudentDTO {
  fullName: string;
  studentId: string;
  collegeName: string;
  department?: string;
  semester?: string;
  targetRole?: string;
  email?: string;
}

const ACTIVE_USER_KEY = 'interva_active_student_session_v1';

async function syncUserToRTDB(user: UserRecord): Promise<void> {
  if (!db) return;
  try {
    const userRef = ref(db, `${FIREBASE_PATHS.USERS}/${sanitizeDbKey(user.id)}`);
    await set(userRef, stripUndefined(user));
  } catch (err) {
    console.warn('[AuthService] Realtime DB user sync failed (cached locally):', err);
  }
}

export class AuthService {
  private currentUser: UserRecord | null = null;
  private isInitialized: boolean = false;

  public async init(): Promise<UserRecord | null> {
    purgeLegacyDatabases();

    if (this.isInitialized && this.currentUser) {
      return this.currentUser;
    }

    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(ACTIVE_USER_KEY);
        if (raw) {
          this.currentUser = JSON.parse(raw) as UserRecord;
        }
      } catch {
        this.currentUser = null;
      }
    }

    // Refresh active user profile from Firebase Realtime Database if available
    if (this.currentUser?.id && db) {
      try {
        const userRef = ref(db, `${FIREBASE_PATHS.USERS}/${sanitizeDbKey(this.currentUser.id)}`);
        const snap = await get(userRef);
        if (snap.exists()) {
          const remoteUser = snap.val() as UserRecord;
          this.currentUser = { ...this.currentUser, ...remoteUser, id: this.currentUser.id };
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(ACTIVE_USER_KEY, JSON.stringify(this.currentUser));
          }
        }
      } catch (err) {
        console.warn('[AuthService] Realtime DB profile refresh skipped:', err);
      }
    }

    this.isInitialized = true;
    return this.currentUser;
  }

  public getCurrentUser(): UserRecord | null {
    return this.currentUser;
  }

  public async directStudentEntry(dto: DirectStudentDTO): Promise<UserRecord> {
    const fullName = dto.fullName.trim();
    const studentId = dto.studentId.trim().toUpperCase();
    const collegeName = dto.collegeName.trim();
    const department = dto.department?.trim() || 'Computer Science & Engineering';
    const semester = dto.semester?.trim() || 'Current Semester';
    const targetRole = dto.targetRole?.trim() || 'Software Engineer';

    const cleanId = studentId.replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'student';
    const email = dto.email?.trim().toLowerCase() || `${cleanId}@student.ai`;

    if (!fullName || fullName.length < 2) {
      throw new Error('Please enter your full name.');
    }
    if (!studentId) {
      throw new Error('Please enter your USN.');
    }
    if (!collegeName) {
      throw new Error('Please enter your College Name.');
    }

    const now = new Date().toISOString();
    const activeUser: UserRecord = {
      id: generateEntryId('stu'),
      email,
      fullName,
      targetRole,
      studentId,
      collegeName,
      department,
      semester,
      avatar: `https://api.dicebear.com/7.x/bottts/svg?seed=${encodeURIComponent(fullName)}`,
      createdAt: now,
      lastLoginAt: now,
    };

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_USER_KEY, JSON.stringify(activeUser));
    }

    this.currentUser = activeUser;
    adminEntryStore.recordLoginEntry(activeUser);
    void syncUserToRTDB(activeUser);

    return activeUser;
  }

  public async logout(): Promise<void> {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(ACTIVE_USER_KEY);
    }
    this.currentUser = null;
  }

  public async updateProfile(updates: Partial<UserRecord>): Promise<UserRecord> {
    if (!this.currentUser) {
      throw new Error('User is not authenticated');
    }
    const updated: UserRecord = { ...this.currentUser, ...updates, id: this.currentUser.id };
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ACTIVE_USER_KEY, JSON.stringify(updated));
    }
    this.currentUser = updated;
    if (!db) return updated;
    try {
      const userRef = ref(db, `${FIREBASE_PATHS.USERS}/${sanitizeDbKey(updated.id)}`);
      await update(userRef, stripUndefined({ ...updates, id: updated.id }));
    } catch {
      await syncUserToRTDB(updated);
    }
    return updated;
  }
}

export const authService = new AuthService();
