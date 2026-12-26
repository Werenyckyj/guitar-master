import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  setDoc,
  deleteDoc,
  onSnapshot,
  collection,
} from 'firebase/firestore';
import {
  Calendar as CalendarIcon,
  Music,
  Kanban,
  Activity,
  Play,
  Square,
  Pause,
  Plus,
  Trash2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  Star,
  Flame,
  Clock,
  Award,
  Mic,
  Video,
  Upload,
  FileText,
  ExternalLink,
  Maximize2,
  Minimize2,
  Search,
  Volume2,
  RotateCcw,
  Sparkles,
  BookOpen,
  X,
  ArrowLeft,
  ArrowRight,
  ListChecks,
  Gauge,
  Radio,
  Save,
  AlertCircle,
  Cloud,
  HardDrive,
  Brain,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

// ============================================================================
// 1. FIREBASE INITIALIZATION & AUTH HELPERS (OUTSIDE COMPONENT)
// ============================================================================
const firebaseConfig = import.meta.env.VITE_FIREBASE_API_KEY
  ? {
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
      appId: import.meta.env.VITE_FIREBASE_APP_ID,
    }
  : null;
const firebaseApp = firebaseConfig ? initializeApp(firebaseConfig) : null;
const auth = firebaseApp ? getAuth(firebaseApp) : null;
const db = firebaseApp
  ? getFirestore(firebaseApp, import.meta.env.VITE_FIREBASE_DATABASE_ID || 'guitar-master-db')
  : null;
const appId = import.meta.env.VITE_APP_ID || 'fretflow-prod';

const googleProvider = firebaseApp ? new GoogleAuthProvider() : null;
if (googleProvider) {
  googleProvider.addScope('https://www.googleapis.com/auth/drive.file');
}

const DRIVE_TOKEN_KEY = 'fretflow_drive_token';

function getStoredDriveToken() {
  try {
    const raw = sessionStorage.getItem(DRIVE_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed.token || Date.now() > parsed.expiresAt) {
      sessionStorage.removeItem(DRIVE_TOKEN_KEY);
      return null;
    }
    return parsed.token;
  } catch {
    return null;
  }
}

function saveDriveToken(token) {
  if (!token) return;
  // Access token Googlu platí ~60 min; ukládáme bezpečně na 50 min
  sessionStorage.setItem(
    DRIVE_TOKEN_KEY,
    JSON.stringify({ token, expiresAt: Date.now() + 50 * 60 * 1000 })
  );
}

function clearDriveToken() {
  sessionStorage.removeItem(DRIVE_TOKEN_KEY);
}

const loginWithGoogle = async () => {
  if (!auth || !googleProvider) return null;
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) {
    saveDriveToken(credential.accessToken);
  }
  return result;
};

const logoutUser = () => {
  clearDriveToken();
  if (!auth) return;
  return signOut(auth);
};

async function ensureDriveToken() {
  const existing = getStoredDriveToken();
  if (existing) return existing;
  if (!auth || !googleProvider) {
    throw new Error('Google Sign-In is not configured.');
  }
  const result = await signInWithPopup(auth, googleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google Drive permission was not granted.');
  }
  saveDriveToken(credential.accessToken);
  return credential.accessToken;
}

// ============================================================================
// 2. INDEXEDDB PERSISTENCE LAYER FOR BINARY BLOBS (AUDIO, VIDEO, PDF)
// ============================================================================
const DB_NAME = 'FretFlowMediaDB';
const DB_VERSION = 1;
const STORE_NAME = 'blobs';

function openMediaDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (e) => {
      const idb = e.target.result;
      if (!idb.objectStoreNames.contains(STORE_NAME)) {
        idb.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function saveBlob(id, blob, meta = {}) {
  const idb = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({
      id,
      blob,
      meta: { ...meta, size: blob.size, savedAt: Date.now() },
    });
    tx.oncomplete = () => resolve(id);
    tx.onerror = () => reject(tx.error);
  });
}

async function getBlob(id) {
  const idb = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function deleteBlob(id) {
  const idb = await openMediaDB();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function getMediaStorageStats() {
  try {
    const idb = await openMediaDB();
    const records = await new Promise((resolve, reject) => {
      const tx = idb.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    let totalBytes = 0;
    records.forEach((r) => {
      totalBytes += r.blob?.size || r.meta?.size || 0;
    });
    let quotaBytes = null;
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      quotaBytes = est.quota || null;
    }
    return { count: records.length, totalBytes, quotaBytes };
  } catch {
    return { count: 0, totalBytes: 0, quotaBytes: null };
  }
}

const formatBytes = (bytes) => {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(i > 1 ? 1 : 0)} ${sizes[i]}`;
};

// ============================================================================
// 2B. GOOGLE DRIVE SYNC HELPERS (PDF + AUDIO + VIDEO)
// ============================================================================
const driveFolderCache = {};
const MULTIPART_LIMIT_BYTES = 4 * 1024 * 1024; // 4 MB (nad limit jde resumable upload)

async function getOrCreateDriveFolder(token, folderName = 'FretFlow PDFs') {
  if (driveFolderCache[folderName]) return driveFolderCache[folderName];

  const escaped = folderName.replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `name='${escaped}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await fetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (searchRes.status === 401) {
    clearDriveToken();
    throw new Error('DRIVE_TOKEN_EXPIRED');
  }
  if (!searchRes.ok) throw new Error(`Drive search failed (${searchRes.status})`);

  const data = await searchRes.json();
  if (data.files?.length > 0) {
    driveFolderCache[folderName] = data.files[0].id;
    return data.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  if (createRes.status === 401) {
    clearDriveToken();
    throw new Error('DRIVE_TOKEN_EXPIRED');
  }
  if (!createRes.ok) throw new Error(`Drive folder creation failed (${createRes.status})`);

  const folder = await createRes.json();
  driveFolderCache[folderName] = folder.id;
  return folder.id;
}

async function uploadFileToDrive(blob, { name, mimeType, folderName }, token) {
  const folderId = await getOrCreateDriveFolder(token, folderName);
  const cleanMime = (mimeType || blob.type || 'application/octet-stream').split(';')[0];
  const metadata = {
    name,
    mimeType: cleanMime,
    parents: [folderId],
  };

  // Menší soubory (PDF, krátké audio): jeden multipart požadavek
  if (blob.size <= MULTIPART_LIMIT_BYTES) {
    const boundary = `fretflow_${Date.now()}`;
    const body = new Blob(
      [
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
        JSON.stringify(metadata),
        `\r\n--${boundary}\r\nContent-Type: ${cleanMime}\r\n\r\n`,
        blob,
        `\r\n--${boundary}--`,
      ],
      { type: `multipart/related; boundary=${boundary}` }
    );

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body,
      }
    );
    if (res.status === 401) {
      clearDriveToken();
      throw new Error('DRIVE_TOKEN_EXPIRED');
    }
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Drive upload failed (${res.status}): ${txt}`);
    }
    return res.json();
  }

  // Větší soubory (video, delší audio): resumable upload bez 5 MB limitu
  const initRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': cleanMime,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify(metadata),
    }
  );
  if (initRes.status === 401) {
    clearDriveToken();
    throw new Error('DRIVE_TOKEN_EXPIRED');
  }
  if (!initRes.ok) {
    const txt = await initRes.text().catch(() => '');
    throw new Error(`Drive upload init failed (${initRes.status}): ${txt}`);
  }

  const uploadUrl = initRes.headers.get('Location');
  if (!uploadUrl) throw new Error('Drive did not return a resumable upload URL.');

  const putRes = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': cleanMime },
    body: blob,
  });
  if (putRes.status === 401) {
    clearDriveToken();
    throw new Error('DRIVE_TOKEN_EXPIRED');
  }
  if (!putRes.ok) {
    const txt = await putRes.text().catch(() => '');
    throw new Error(`Drive resumable PUT failed (${putRes.status}): ${txt}`);
  }
  return putRes.json();
}

async function downloadFileFromDrive(fileId, token, fallbackMime = 'application/octet-stream') {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (res.status === 401) {
    clearDriveToken();
    throw new Error('DRIVE_TOKEN_EXPIRED');
  }
  if (!res.ok) throw new Error(`Drive download failed (${res.status})`);
  const rawBlob = await res.blob();
  const mime = rawBlob.type || fallbackMime;
  return new Blob([rawBlob], { type: mime });
}

async function deleteFileFromDrive(fileId, token) {
  if (!fileId || !token) return;
  await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {});
}

// Zkratky pro PDF (kompatibilní se SongDetailModal)
const uploadPdfToDrive = (file, token) =>
  uploadFileToDrive(
    file,
    { name: file.name, mimeType: file.type || 'application/pdf', folderName: 'FretFlow PDFs' },
    token
  );
const downloadPdfFromDrive = (fileId, token) =>
  downloadFileFromDrive(fileId, token, 'application/pdf');
const deletePdfFromDrive = deleteFileFromDrive;

// Zkratka pro audio/video záznamy z tréninků
async function uploadRecordingToDrive(blob, mediaType, token) {
  const cleanMime = (blob.type || (mediaType === 'video' ? 'video/webm' : 'audio/webm')).split(';')[0];
  const ext = cleanMime.includes('mp4') ? 'mp4' : cleanMime.includes('ogg') ? 'ogg' : 'webm';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const name = `fretflow_${mediaType}_${stamp}.${ext}`;
  return uploadFileToDrive(
    blob,
    { name, mimeType: cleanMime, folderName: 'FretFlow Recordings' },
    token
  );
}

// ============================================================================
// 3. GEMINI AI PRACTICE COACH API HELPER (MULTIMODAL + EXPONENTIAL BACKOFF)
// ============================================================================
const MAX_AI_MEDIA_BYTES = 12 * 1024 * 1024; // 12 MB safe limit for inlineData

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result === 'string') {
        const base64 = result.split(',')[1];
        resolve(base64);
      } else {
        reject(new Error('Failed to read media blob'));
      }
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

async function fetchWithBackoff(url, options, maxRetries = 3) {
  let delay = 1000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, options);
    if (res.ok) return res;
    if (attempt === maxRetries || (res.status !== 429 && res.status < 500)) {
      const errText = await res.text().catch(() => '');
      throw new Error(`API error ${res.status}: ${errText || res.statusText}`);
    }
    await new Promise((r) => setTimeout(r, delay));
    delay *= 2;
  }
}

async function requestAICoachFeedback({ logEntry, songTitles }) {
  const apiUrl = '/api/coach';

  const phasesText = (logEntry.phases || [])
    .map((p) => `- ${p.name} (${p.minutes}m, ${p.completed ? 'completed' : 'skipped'}): ${p.notes || 'No notes'}`)
    .join('\n');

  const promptText = [
    `Analyze this guitar practice session and give practical, honest, encouraging coaching feedback.`,
    `Session Template: ${logEntry.templateName}`,
    `Guitar Focus: ${logEntry.guitarFocus}`,
    `Total Duration: ${logEntry.totalMinutes} minutes`,
    `Peak BPM: ${logEntry.peakBpm || 'Not logged'} (Subdivision: ${logEntry.subdivision || 1} notes/beat, NPS: ${logEntry.nps || 'N/A'})`,
    `Songs Practiced: ${songTitles.length > 0 ? songTitles.join(', ') : 'None linked'}`,
    `Phases:\n${phasesText}`,
    `User Journal — Problem Spots: ${logEntry.journal?.problemSpots || 'None noted'}`,
    `User Journal — Plan for Next Session: ${logEntry.journal?.nextPlan || 'None noted'}`,
    `User Journal — General Notes: ${logEntry.journal?.notes || 'None noted'}`,
  ].join('\n');

  const parts = [{ text: promptText }];
  let mediaAnalyzed = false;
  let mediaSkippedReason = '';

  // Attach first recording if available and within safe size limit
  // Attach first recording if available (local cache or Google Drive) and within safe size limit
  if (logEntry.media && logEntry.media.length > 0) {
    const firstMedia = logEntry.media[0];
    const cacheKey = firstMedia.blobId || (firstMedia.driveFileId ? `drive_${firstMedia.driveFileId}` : null);
    let record = cacheKey ? await getBlob(cacheKey) : null;

    if (!record?.blob && firstMedia.driveFileId) {
      const token = getStoredDriveToken();
      if (token) {
        try {
          const fallbackMime = firstMedia.type === 'video' ? 'video/webm' : 'audio/webm';
          const downloaded = await downloadFileFromDrive(firstMedia.driveFileId, token, fallbackMime);
          if (cacheKey) {
            await saveBlob(cacheKey, downloaded, { name: firstMedia.name || 'recording', type: downloaded.type });
          }
          record = { blob: downloaded };
        } catch (err) {
          console.warn('AI Coach could not fetch recording from Drive:', err);
          mediaSkippedReason =
            'Recording is on Google Drive, but Drive access expired. Open the recording once to refresh access, then re-run AI Coach.';
        }
      } else {
        mediaSkippedReason =
          'Recording is stored on Google Drive and not cached on this device yet. Play/load it once, then re-run AI Coach.';
      }
    }

    if (record?.blob) {
      if (record.blob.size <= MAX_AI_MEDIA_BYTES) {
        const base64Data = await blobToBase64(record.blob);
        const rawMime = (record.blob.type || (firstMedia.type === 'video' ? 'video/webm' : 'audio/webm')).split(';')[0];
        parts.push({
          inlineData: {
            mimeType: rawMime,
            data: base64Data,
          },
        });
        mediaAnalyzed = true;
      } else {
        mediaSkippedReason = `Recording (${formatBytes(record.blob.size)}) exceeded the 12 MB limit for AI audio/video analysis, so feedback was generated from your session log and notes.`;
      }
    }
  }

  const systemInstruction = `You are an expert, practical guitar coach. Evaluate the player's practice session${
    mediaAnalyzed
      ? ' AND their attached audio/video playing clip (listen carefully for rhythm/timing feel, tone clarity, string muting/noise, phrasing, and consistency)'
      : ''
  }. Be direct, constructive, and specific. Avoid fluff or generic praise.`;

  const payload = {
    contents: [{ role: 'user', parts }],
    systemInstruction: { parts: [{ text: systemInstruction }] },
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          overallScore: { type: 'INTEGER', description: 'Score from 1 to 10' },
          vibe: { type: 'STRING', description: 'Short 1-sentence overall summary / vibe' },
          strengths: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: '2 to 4 specific things that went well',
          },
          issues: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: '2 to 4 specific mistakes, technical issues, or gaps spotted',
          },
          tips: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: '2 to 4 concrete, actionable drills or tips for the next session',
          },
        },
        required: ['overallScore', 'vibe', 'strengths', 'issues', 'tips'],
      },
    },
  };

  const res = await fetchWithBackoff(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json();
  const rawJson = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawJson) throw new Error('Empty response from AI Coach.');

  const parsed = JSON.parse(rawJson);
  return {
    ...parsed,
    mediaAnalyzed,
    mediaSkippedReason,
    generatedAt: Date.now(),
  };
}

// ============================================================================
// 4. CONSTANTS, TEMPLATES, DRILLS, TUNINGS & STARTER DATA
// ============================================================================
const uid = () => `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

const formatDateKey = (date) => {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const formatRelativeDate = (dateStr) => {
  if (!dateStr) return 'Never';
  const todayKey = formatDateKey(new Date());
  if (dateStr === todayKey) return 'Today';
  const target = new Date(dateStr + 'T12:00:00');
  const today = new Date(todayKey + 'T12:00:00');
  const diffDays = Math.round((today - target) / (1000 * 60 * 60 * 24));
  if (diffDays === 1) return 'Yesterday';
  if (diffDays > 1 && diffDays < 30) return `${diffDays} days ago`;
  return target.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const PRACTICE_TEMPLATES = {
  quick30: {
    id: 'quick30',
    name: '30 Min Quick Routine',
    description: 'Balanced daily routine across all 6 core pillars.',
    phases: [
      { id: 'p1', name: 'Warm-up', minutes: 3, notes: 'Finger stretches, slow open-string picking, relaxed wrist.' },
      { id: 'p2', name: 'Technique', minutes: 8, notes: 'Focused metronome drill (barre chords, alternate picking, or legato).' },
      { id: 'p3', name: 'Rhythm', minutes: 5, notes: 'Palm muting, tight downstrokes, syncopation, or 16th-note subdivisions.' },
      { id: 'p4', name: 'Repertoire', minutes: 8, notes: 'Drill the hardest 2–4 bars of your current song.' },
      { id: 'p5', name: 'Theory & Ear', minutes: 3, notes: 'Fretboard note finding, scale singing, or interval recognition.' },
      { id: 'p6', name: 'Creativity', minutes: 3, notes: 'Improvise over a backing track or sketch a short riff.' },
    ],
  },
  truefire45: {
    id: 'truefire45',
    name: '45 Min TrueFire-Style',
    description: 'Immediate musical application: connect drills directly to songs.',
    phases: [
      { id: 'p1', name: 'Warm-up', minutes: 5, notes: 'Chromatic spider walk & hand relaxation check.' },
      { id: 'p2', name: 'Technique', minutes: 10, notes: 'E-shape & A-shape barre transitions with clean muting.' },
      { id: 'p3', name: 'Theory & Ear', minutes: 10, notes: 'Pentatonic / 3NPS major & minor patterns across the neck.' },
      { id: 'p4', name: 'Repertoire', minutes: 20, notes: 'Apply today’s chords & scales directly inside repertoire songs.' },
    ],
  },
  full60: {
    id: 'full60',
    name: '60 Min Full Routine',
    description: 'Deep intermediate workout with 3x5m technique rotations and journaling.',
    phases: [
      { id: 'p1', name: 'Warm-up', minutes: 5, notes: 'Gentle stretch, posture & tension check.' },
      { id: 'p2', name: 'Technique', minutes: 15, notes: '3x5m rotations: picking precision, legato, string muting.' },
      { id: 'p3', name: 'Rhythm', minutes: 10, notes: 'Subdivision switching (triplets vs 16ths) & tight muting.' },
      { id: 'p4', name: 'Repertoire', minutes: 15, notes: 'Target problem sections slowly, then build tempo by +2–5 BPM.' },
      { id: 'p5', name: 'Theory & Ear', minutes: 5, notes: 'Triads on D-G-B strings & transcribing short melodies.' },
      { id: 'p6', name: 'Creativity', minutes: 8, notes: 'Record a riff or solo over a jam track.' },
      { id: 'p7', name: 'Journal', minutes: 2, notes: 'Log peak BPM, problem spots, and tomorrow’s starting point.' },
    ],
  },
  custom: {
    id: 'custom',
    name: 'Custom Session',
    description: 'Build your own custom phase sequence.',
    phases: [
      { id: 'p1', name: 'Warm-up', minutes: 5, notes: 'Loosen up hands and check tuning.' },
      { id: 'p2', name: 'Repertoire', minutes: 20, notes: 'Custom practice goal.' },
    ],
  },
};

const DRILL_IDEAS = [
  {
    title: 'Barre Chord Incremental Drill',
    category: 'Technique',
    bpm: '50–70 BPM',
    desc: 'At the 5th fret, barre only the top 2 strings (e, B) until crystal clear. Add the G string, then gradually expand to all 6 strings.',
  },
  {
    title: 'Travis Picking Thumb Independence',
    category: 'Acoustic',
    bpm: '60–80 BPM',
    desc: 'Hold C or G. Play steady alternating quarter-note bass with your thumb for 2 minutes until automatic, then layer syncopated treble notes.',
  },
  {
    title: 'Alternate Picking & Palm Muting',
    category: 'Electric',
    bpm: '90–140 BPM',
    desc: 'Alternate tight palm-muted 8th+two-16th gallops on the low E string with clean unmuted power chords. Record yourself to check for string noise.',
  },
  {
    title: '3NPS Scales (Upstrokes & Legato)',
    category: 'Electric',
    bpm: '70–110 BPM',
    desc: 'Play A natural minor (3 notes per string) using ONLY upstrokes, then run it picking only the first note per string (hammer-ons/pull-offs).',
  },
  {
    title: '40–60 BPM Chord Switching',
    category: 'Rhythm',
    bpm: '40–60 BPM',
    desc: 'Pick 2 chords. Strum once every 4 clicks. Bump +5 BPM once clean, then switch every 2 beats, then every 1 beat.',
  },
  {
    title: 'Single-Note Fretboard Finder',
    category: 'Theory',
    bpm: '60 BPM',
    desc: 'Pick one random note (e.g. F or C#) and locate & play it on every single string between frets 0 and 12 in time with the click.',
  },
];

const DEFAULT_TIER_LABELS = {
  0: 'Overview & Listening Notes',
  1: 'Basic Chords / Riff (Slow)',
  2: 'Full Structure with Tabs',
  3: 'Full Tempo Clean',
  4: 'Dynamics, Embellishments & Solo',
  5: 'Performance Ready & Memorized',
};

const createDefaultTiers = (overrides = {}) => {
  const tiers = {};
  for (let i = 0; i <= 5; i++) {
    tiers[i] = {
      label: DEFAULT_TIER_LABELS[i],
      targetBpm: '',
      notes: '',
      links: [],
      pdfBlobId: null,
      pdfName: '',
      pdfUrl: '',
      ...(overrides[i] || {}),
    };
  }
  return tiers;
};

const TUNING_PRESETS = {
  standard: {
    name: 'Standard (E A D G B E)',
    strings: [
      { label: 'E2', freq: 82.41 },
      { label: 'A2', freq: 110.0 },
      { label: 'D3', freq: 146.83 },
      { label: 'G3', freq: 196.0 },
      { label: 'B3', freq: 246.94 },
      { label: 'e4', freq: 329.63 },
    ],
  },
  dropD: {
    name: 'Drop D (D A D G B E)',
    strings: [
      { label: 'D2', freq: 73.42 },
      { label: 'A2', freq: 110.0 },
      { label: 'D3', freq: 146.83 },
      { label: 'G3', freq: 196.0 },
      { label: 'B3', freq: 246.94 },
      { label: 'e4', freq: 329.63 },
    ],
  },
  dadgad: {
    name: 'DADGAD (D A D G A D)',
    strings: [
      { label: 'D2', freq: 73.42 },
      { label: 'A2', freq: 110.0 },
      { label: 'D3', freq: 146.83 },
      { label: 'G3', freq: 196.0 },
      { label: 'A3', freq: 220.0 },
      { label: 'D4', freq: 293.66 },
    ],
  },
  openG: {
    name: 'Open G (D G D G B D)',
    strings: [
      { label: 'D2', freq: 73.42 },
      { label: 'G2', freq: 98.0 },
      { label: 'D3', freq: 146.83 },
      { label: 'G3', freq: 196.0 },
      { label: 'B3', freq: 246.94 },
      { label: 'D4', freq: 293.66 },
    ],
  },
  openD: {
    name: 'Open D (D A D F# A D)',
    strings: [
      { label: 'D2', freq: 73.42 },
      { label: 'A2', freq: 110.0 },
      { label: 'D3', freq: 146.83 },
      { label: 'F#3', freq: 185.0 },
      { label: 'A3', freq: 220.0 },
      { label: 'D4', freq: 293.66 },
    ],
  },
};

function getStarterSongs() {
  const today = new Date();
  const d1 = new Date(today);
  d1.setDate(Math.max(1, today.getDate() - 2));
  const d2 = new Date(today);
  d2.setDate(Math.max(1, today.getDate() - 1));
  const dateKey1 = formatDateKey(d1);
  const dateKey2 = formatDateKey(d2);

  return [
    {
      id: 'song_hurt',
      title: 'Hurt',
      artist: 'Johnny Cash',
      guitarType: 'Acoustic',
      status: 'Learned',
      tuning: 'Standard E',
      tags: ['arpeggio', 'dynamics', 'campfire'],
      rating: 4,
      lastPlayed: dateKey1,
      tiers: createDefaultTiers({
        0: { notes: 'Ideal bridge between single-note bass picks, strummed chords, and dramatic dynamic swells.' },
        1: { targetBpm: '75', notes: 'Verse: Am - C - D. Pick root note, next string, then gentle down-strum.' },
        2: { targetBpm: '85', notes: 'Chorus: Am - F - C - G with clean F barre transitions.' },
        3: { targetBpm: '90', notes: 'Steady pulse throughout without rushing the chorus.' },
        4: { targetBpm: '90', notes: 'Build from whisper-quiet verse to emotionally charged final chorus.' },
        5: { targetBpm: '90', notes: 'Memorized performance with vocal phrasing.' },
      }),
    },
    {
      id: 'song_wywh',
      title: 'Wish You Were Here',
      artist: 'Pink Floyd',
      guitarType: 'Acoustic',
      status: 'Learning',
      tuning: 'Standard E',
      tags: ['classic rock', 'embellishments', 'hammer-on'],
      rating: 3,
      lastPlayed: dateKey2,
      tiers: createDefaultTiers({
        0: {
          notes: 'Anchor pinky and ring finger on 3rd fret B & e strings for the iconic intro riff.',
          links: [{ id: 'l1', label: 'Ultimate Guitar Chords', url: 'https://www.ultimate-guitar.com' }],
        },
        1: { targetBpm: '50', notes: 'Em7 -> G -> Em7 -> A7sus4 intro riff with clean hammer-ons on A & D strings.' },
        2: { targetBpm: '60', notes: 'Connect intro riff smoothly into verse strumming (C - D - Am - G).' },
        3: { targetBpm: '63', notes: 'Full tempo (~63 BPM) plus intro acoustic solo with clean slides.' },
        4: { targetBpm: '63', notes: 'Dynamic contrast between delicate intro and fuller chorus strumming.' },
        5: { targetBpm: '63', notes: 'Play start to finish memorized with backing track.' },
      }),
    },
    {
      id: 'song_house',
      title: 'House of the Rising Sun',
      artist: 'The Animals',
      guitarType: 'Both',
      status: 'Learned',
      tuning: 'Standard E',
      tags: ['6/8 time', 'arpeggio', 'barre'],
      rating: 4,
      lastPlayed: dateKey1,
      tiers: createDefaultTiers({
        0: { notes: '6/8 arpeggio staple. Great for both pick control and fingerpicking.' },
        1: { targetBpm: '60', notes: 'Am - C - D - F - Am - C - E - E. Focus on clean F barre.' },
        2: { targetBpm: '70', notes: 'Consistent 6/8 sweep-arpeggio up and down across the strings.' },
        3: { targetBpm: '78', notes: 'Full tempo with zero muted/buzzing arpeggio notes.' },
        4: { targetBpm: '78', notes: 'Dynamic swell on the E7 turnaround.' },
        5: { targetBpm: '78', notes: 'Effortless performance with eyes closed.' },
      }),
    },
    {
      id: 'song_smoke',
      title: 'Smoke on the Water',
      artist: 'Deep Purple',
      guitarType: 'Electric',
      status: 'Learned',
      tuning: 'Standard E',
      tags: ['rock', 'double stops', 'power chords'],
      rating: 5,
      lastPlayed: dateKey1,
      tiers: createDefaultTiers({
        0: { notes: 'Iconic 4th-interval double-stop riff on D & G strings.' },
        1: { targetBpm: '85', notes: 'Clean 0-3-5 / 0-3-6-5 / 0-3-5-3-0 double stops without open-string buzz.' },
        2: { targetBpm: '105', notes: 'Add verse palm-muted G5 groove and chorus C5 - Ab5.' },
        3: { targetBpm: '112', notes: 'Full tempo 112 BPM with tight groove.' },
        4: { targetBpm: '112', notes: 'Finger-plucked main riff for authentic snap + bluesy solo.' },
        5: { targetBpm: '112', notes: 'Stage ready.' },
      }),
    },
    {
      id: 'song_paranoid',
      title: 'Paranoid',
      artist: 'Black Sabbath',
      guitarType: 'Electric',
      status: 'Learning',
      tuning: 'Standard E',
      tags: ['metal', 'power chords', 'alternate picking'],
      rating: 2,
      lastPlayed: dateKey2,
      tiers: createDefaultTiers({
        0: { notes: 'Classic right-hand precision and noise-control test under distortion.' },
        1: { targetBpm: '110', notes: 'Main E5 riff at 12th fret with hammer-ons (12-14 on A & D strings).' },
        2: { targetBpm: '140', notes: 'Verse palm-muted 8th-note power chords (E5 - D5 - G5 - D5 - E5).' },
        3: { targetBpm: '163', notes: 'Full tempo 163 BPM! Record a take and inspect muting.' },
        4: { targetBpm: '163', notes: 'E minor pentatonic solo with accurate whole-step bends and vibrato.' },
        5: { targetBpm: '163', notes: 'Full song with solo over backing track.' },
      }),
    },
    {
      id: 'song_bib',
      title: 'Back in Black',
      artist: 'AC/DC',
      guitarType: 'Electric',
      status: 'Learning',
      tuning: 'Standard E',
      tags: ['rock', 'open chords', 'groove'],
      rating: 2,
      lastPlayed: dateKey2,
      tiers: createDefaultTiers({
        0: { notes: 'Tight rock groove, crisp chord muting, and iconic E minor pentatonic turnaround lick.' },
        1: { targetBpm: '75', notes: 'E5 - D5 - A5 chord hits with sharp rests in between.' },
        2: { targetBpm: '88', notes: 'Add the quick 3-0-3-0-2b pull-off lick cleanly in time.' },
        3: { targetBpm: '94', notes: 'Full tempo 94 BPM with rock-solid pocket.' },
        4: { targetBpm: '94', notes: 'Chorus power chords + Angus Young vibrato on the solo.' },
        5: { targetBpm: '94', notes: 'Full song performance.' },
      }),
    },
    {
      id: 'song_sandman',
      title: 'Enter Sandman',
      artist: 'Metallica',
      guitarType: 'Electric',
      status: 'Planned',
      tuning: 'Standard E',
      tags: ['metal', 'palm muting', 'arpeggio'],
      rating: 1,
      lastPlayed: null,
      tiers: createDefaultTiers({
        0: { notes: 'Combines clean arpeggiated intro with heavy palm-muted distorted groove.' },
        1: { targetBpm: '90', notes: 'Clean intro riff letting notes ring cleanly.' },
        2: { targetBpm: '110', notes: 'Heavy main riff with tight palm muting on the low E string.' },
        3: { targetBpm: '123', notes: 'Full tempo 123 BPM with seamless clean-to-distortion switching.' },
        4: { targetBpm: '123', notes: 'Pre-chorus & chorus groove + solo phrasing.' },
        5: { targetBpm: '123', notes: 'Full band play-along.' },
      }),
    },
    {
      id: 'song_sultans',
      title: 'Sultans of Swing',
      artist: 'Dire Straits',
      guitarType: 'Electric',
      status: 'Planned',
      tuning: 'Standard E',
      tags: ['fingerstyle electric', 'triads', 'solo'],
      rating: 0,
      lastPlayed: null,
      tiers: createDefaultTiers({
        0: { notes: 'Connects rhythm triads, fingerstyle electric attack, and iconic D minor arpeggio solo.' },
        1: { targetBpm: '100', notes: 'Verse chords: Dm - C - Bb - A7 with clean rhythmic comping.' },
        2: { targetBpm: '125', notes: 'Add signature triad fills between vocal lines.' },
        3: { targetBpm: '148', notes: 'Full tempo 148 BPM rhythm and first solo.' },
        4: { targetBpm: '148', notes: 'Master the fast 16th-note triad arpeggio outro solo.' },
        5: { targetBpm: '148', notes: 'Full fingerstyle electric performance.' },
      }),
    },
  ];
}

// ============================================================================
// 5. HIGH-PRECISION WEB AUDIO METRONOME & TUNER HOOK
//    (Beat updates are isolated via subscription so parent timer NEVER resets!)
// ============================================================================
function useAudioEngine() {
  const [isPlaying, setIsPlaying] = useState(false);
  const [bpm, setBpmState] = useState(100);
  const [timeSig, setTimeSig] = useState('4/4');
  const [subdivision, setSubdivision] = useState(1);
  const [accentFirst, setAccentFirst] = useState(true);
  const [soundPreset, setSoundPreset] = useState('click');
  const [volume, setVolume] = useState(0.75);
  const [currentBeat, setCurrentBeat] = useState(-1);

  const audioCtxRef = useRef(null);
  const timerIdRef = useRef(null);
  const nextNoteTimeRef = useRef(0);
  const currentStepRef = useRef(0);

  const stateRef = useRef({
    bpm,
    timeSig,
    subdivision,
    accentFirst,
    soundPreset,
    volume,
  });

  useEffect(() => {
    stateRef.current = { bpm, timeSig, subdivision, accentFirst, soundPreset, volume };
  }, [bpm, timeSig, subdivision, accentFirst, soundPreset, volume]);

  const ensureAudioCtx = useCallback(() => {
    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === 'suspended') {
      audioCtxRef.current.resume();
    }
    return audioCtxRef.current;
  }, []);

  const getBeatsPerBar = (sig) => {
    const [num] = sig.split('/').map(Number);
    return num || 4;
  };

  const playClickSound = useCallback((time, isDownbeat, isMainBeat) => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const { soundPreset: preset, volume: vol, accentFirst: accent } = stateRef.current;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    let freq = 800;
    let duration = 0.035;
    let peakGain = vol * (isMainBeat ? 0.9 : 0.42);

    if (preset === 'click') {
      osc.type = 'triangle';
      freq = isDownbeat && accent ? 1350 : isMainBeat ? 920 : 620;
      duration = 0.03;
    } else if (preset === 'woodblock') {
      osc.type = 'sine';
      freq = isDownbeat && accent ? 1050 : isMainBeat ? 760 : 540;
      duration = 0.045;
    } else {
      osc.type = 'square';
      freq = isDownbeat && accent ? 1200 : isMainBeat ? 880 : 660;
      duration = 0.025;
      peakGain *= 0.55;
    }

    osc.frequency.setValueAtTime(freq, time);
    gain.gain.setValueAtTime(0.001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.002, peakGain), time + 0.003);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    osc.start(time);
    osc.stop(time + duration + 0.01);
  }, []);

  const playChime = useCallback(() => {
    const ctx = ensureAudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      gain.gain.setValueAtTime(0.001, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.18, now + idx * 0.12 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.12 + 0.5);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.55);
    });
  }, [ensureAudioCtx]);

  // Reference tuner tone generator
  const tunerOscRef = useRef(null);
  const tunerGainRef = useRef(null);
  const [activeTunerNote, setActiveTunerNote] = useState(null);

  const stopTunerTone = useCallback(() => {
    if (tunerOscRef.current) {
      try {
        tunerOscRef.current.stop();
        tunerOscRef.current.disconnect();
      } catch {}
      tunerOscRef.current = null;
    }
    if (tunerGainRef.current) {
      try {
        tunerGainRef.current.disconnect();
      } catch {}
      tunerGainRef.current = null;
    }
    setActiveTunerNote(null);
  }, []);

  const playTunerTone = useCallback(
    (label, freq, loop = false) => {
      stopTunerTone();
      const ctx = ensureAudioCtx();
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(freq * 4, now);
      filter.frequency.exponentialRampToValueAtTime(freq * 1.8, now + 1.2);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.32, now + 0.015);

      if (!loop) {
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 2.6);
      }

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      tunerOscRef.current = osc;
      tunerGainRef.current = gain;
      setActiveTunerNote(label);

      if (!loop) {
        osc.stop(now + 2.65);
        osc.onended = () => {
          setActiveTunerNote((prev) => (prev === label ? null : prev));
        };
      }
    },
    [ensureAudioCtx, stopTunerTone]
  );

  const scheduleNotes = useCallback(() => {
    const ctx = audioCtxRef.current;
    if (!ctx) return;
    const lookahead = 0.1;

    while (nextNoteTimeRef.current < ctx.currentTime + lookahead) {
      const s = stateRef.current;
      const beatsPerBar = getBeatsPerBar(s.timeSig);
      const totalStepsPerBar = beatsPerBar * s.subdivision;
      const stepInBar = currentStepRef.current % totalStepsPerBar;
      const isMainBeat = stepInBar % s.subdivision === 0;
      const beatIndex = Math.floor(stepInBar / s.subdivision);
      const isDownbeat = stepInBar === 0;

      playClickSound(nextNoteTimeRef.current, isDownbeat, isMainBeat);

      if (isMainBeat) {
        const delayMs = Math.max(0, (nextNoteTimeRef.current - ctx.currentTime) * 1000);
        setTimeout(() => {
          setCurrentBeat(beatIndex);
        }, delayMs);
      }

      const secondsPerBeat = 60.0 / s.bpm;
      nextNoteTimeRef.current += secondsPerBeat / s.subdivision;
      currentStepRef.current += 1;
    }
  }, [playClickSound]);

  const startMetronome = useCallback(() => {
    const ctx = ensureAudioCtx();
    currentStepRef.current = 0;
    nextNoteTimeRef.current = ctx.currentTime + 0.05;
    setIsPlaying(true);
    timerIdRef.current = setInterval(scheduleNotes, 25);
  }, [ensureAudioCtx, scheduleNotes]);

  const stopMetronome = useCallback(() => {
    if (timerIdRef.current) {
      clearInterval(timerIdRef.current);
      timerIdRef.current = null;
    }
    setIsPlaying(false);
    setCurrentBeat(-1);
  }, []);

  const toggleMetronome = useCallback(() => {
    if (isPlaying) stopMetronome();
    else startMetronome();
  }, [isPlaying, startMetronome, stopMetronome]);

  useEffect(() => {
    return () => {
      if (timerIdRef.current) clearInterval(timerIdRef.current);
      stopTunerTone();
    };
  }, [stopTunerTone]);

  const setBpm = useCallback((val) => {
    setBpmState(Math.max(40, Math.min(240, Number(val) || 40)));
  }, []);

  const tapTimesRef = useRef([]);
  const handleTapTempo = useCallback(() => {
    const now = performance.now();
    const taps = tapTimesRef.current.filter((t) => now - t < 2200);
    taps.push(now);
    tapTimesRef.current = taps;
    if (taps.length >= 2) {
      const diffs = [];
      for (let i = 1; i < taps.length; i++) diffs.push(taps[i] - taps[i - 1]);
      const avg = diffs.reduce((a, b) => a + b, 0) / diffs.length;
      const calcBpm = Math.round(60000 / avg);
      if (calcBpm >= 40 && calcBpm <= 240) setBpmState(calcBpm);
    }
  }, []);

  const nps = ((bpm * subdivision) / 60).toFixed(2);

  return {
    isPlaying,
    bpm,
    setBpm,
    timeSig,
    setTimeSig,
    subdivision,
    setSubdivision,
    accentFirst,
    setAccentFirst,
    soundPreset,
    setSoundPreset,
    volume,
    setVolume,
    currentBeat,
    beatsPerBar: getBeatsPerBar(timeSig),
    nps,
    toggleMetronome,
    stopMetronome,
    handleTapTempo,
    playChime,
    activeTunerNote,
    playTunerTone,
    stopTunerTone,
  };
}

async function savePracticeMedia(blob, mediaType) {
  let driveFileId = null;
  let driveName = '';

  if (auth?.currentUser) {
    try {
      const token = getStoredDriveToken() || (await ensureDriveToken());
      try {
        const uploaded = await uploadRecordingToDrive(blob, mediaType, token);
        driveFileId = uploaded.id;
        driveName = uploaded.name;
      } catch (err) {
        if (err.message === 'DRIVE_TOKEN_EXPIRED') {
          const fresh = await ensureDriveToken();
          const uploaded = await uploadRecordingToDrive(blob, mediaType, fresh);
          driveFileId = uploaded.id;
          driveName = uploaded.name;
        } else {
          console.error('Drive recording upload error:', err);
        }
      }
    } catch (authErr) {
      console.warn('Drive auth skipped for recording, keeping local copy only:', authErr);
    }
  }

  const blobId = driveFileId ? `drive_${driveFileId}` : `rec_${uid()}`;
  await saveBlob(blobId, blob, { type: blob.type, mediaType, name: driveName });

  return {
    id: uid(),
    blobId,
    driveFileId,
    type: mediaType, // 'audio' | 'video'
    name: driveName || `${mediaType === 'video' ? 'Video' : 'Audio'} take`,
    size: blob.size,
    createdAt: Date.now(),
  };
}

// ============================================================================
// 6. REUSABLE UI HELPERS (STARS, AI FEEDBACK CARD, MEDIA PLAYER, RECORDER)
// ============================================================================
function StarRating({ value, onChange, size = 16, interactive = false }) {
  return (
    <div className="inline-flex items-center gap-0.5">
      {[1, 2, 3, 4, 5].map((star) => {
        const filled = star <= value;
        return (
          <button
            key={star}
            type="button"
            disabled={!interactive}
            onClick={(e) => {
              if (!interactive) return;
              e.stopPropagation();
              onChange(value === star ? 0 : star);
            }}
            className={`${interactive ? 'cursor-pointer hover:scale-110 transition-transform' : 'cursor-default'} focus:outline-none`}
            title={interactive ? `Set ${star} star${star > 1 ? 's' : ''}` : `${value}/5 stars`}
          >
            <Star
              size={size}
              className={filled ? 'fill-amber-400 text-amber-400' : 'text-zinc-600'}
            />
          </button>
        );
      })}
    </div>
  );
}

function AICoachReportCard({ feedback, onRerun, isLoading }) {
  if (isLoading) {
    return (
      <div className="bg-amber-500/5 border border-amber-500/30 rounded-xl p-4 flex items-center gap-3">
        <Loader2 size={18} className="text-amber-400 animate-spin shrink-0" />
        <div>
          <div className="text-xs font-bold text-amber-300">AI Guitar Coach is analyzing your session...</div>
          <div className="text-[11px] text-zinc-400">
            Evaluating your routine, tempo, journal notes, and any attached audio/video recording.
          </div>
        </div>
      </div>
    );
  }

  if (!feedback) return null;

  return (
    <div className="bg-gradient-to-br from-[#161923] to-[#11131a] border border-amber-500/35 rounded-xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-amber-500/20 flex items-center justify-center text-amber-400">
            <Brain size={15} />
          </div>
          <div>
            <div className="text-xs font-bold text-white flex items-center gap-2">
              AI Coach Feedback
              <span className="px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 font-mono text-[11px]">
                {feedback.overallScore}/10
              </span>
              {feedback.mediaAnalyzed && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                  Audio/Video Analyzed
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-300 mt-0.5">{feedback.vibe}</p>
          </div>
        </div>
        {onRerun && (
          <button
            type="button"
            onClick={onRerun}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-amber-300 hover:bg-[#252936] transition-colors"
            title="Re-run AI Coach analysis"
          >
            <RefreshCw size={13} />
          </button>
        )}
      </div>

      {feedback.mediaSkippedReason && (
        <div className="text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2">
          {feedback.mediaSkippedReason}
        </div>
      )}

      <div className="grid grid-cols-1 gap-2.5 text-xs">
        {feedback.strengths?.length > 0 && (
          <div className="bg-[#0c0d10]/80 rounded-lg p-2.5 border border-emerald-500/20">
            <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 mb-1">
              What Went Well
            </div>
            <ul className="list-disc list-inside space-y-1 text-zinc-300">
              {feedback.strengths.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}

        {feedback.issues?.length > 0 && (
          <div className="bg-[#0c0d10]/80 rounded-lg p-2.5 border border-red-500/20">
            <div className="text-[11px] font-bold uppercase tracking-wider text-red-400 mb-1">
              Mistakes & Issues Spotted
            </div>
            <ul className="list-disc list-inside space-y-1 text-zinc-300">
              {feedback.issues.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}

        {feedback.tips?.length > 0 && (
          <div className="bg-[#0c0d10]/80 rounded-lg p-2.5 border border-amber-500/20">
            <div className="text-[11px] font-bold uppercase tracking-wider text-amber-400 mb-1">
              Actionable Tips & Drills for Next Session
            </div>
            <ul className="list-disc list-inside space-y-1 text-zinc-300">
              {feedback.tips.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

function MediaAttachmentPlayer({ item, onDelete }) {
  const [src, setSrc] = useState(null);
  const [loading, setLoading] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [error, setError] = useState('');
  const objectUrlRef = useRef(null);

  const setSafeSrc = useCallback((blob) => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (blob) {
      const nextUrl = URL.createObjectURL(blob);
      objectUrlRef.current = nextUrl;
      setSrc(nextUrl);
    } else {
      setSrc(null);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    setSafeSrc(null);
    setError('');
    setNeedsAuth(false);
    setLoading(true);

    const load = async () => {
      const cacheKey = item.blobId || (item.driveFileId ? `drive_${item.driveFileId}` : null);

      try {
        if (cacheKey) {
          const rec = await getBlob(cacheKey);
          if (mounted && rec?.blob) {
            setSafeSrc(rec.blob);
            return;
          }
        }

        if (item.driveFileId) {
          const token = getStoredDriveToken();
          if (!token) {
            if (mounted) setNeedsAuth(true);
            return;
          }

          const fallbackMime = item.type === 'video' ? 'video/webm' : 'audio/webm';
          const blob = await downloadFileFromDrive(item.driveFileId, token, fallbackMime);
          if (cacheKey) {
            await saveBlob(cacheKey, blob, {
              type: blob.type,
              mediaType: item.type,
              name: item.name,
            });
          }
          if (mounted) {
            setSafeSrc(blob);
          }
        }
      } catch (err) {
        if (!mounted) return;
        if (err.message === 'DRIVE_TOKEN_EXPIRED') {
          setNeedsAuth(true);
        } else {
          console.error('Drive recording load error:', err);
          setError('Failed to load recording from Google Drive.');
        }
      } finally {
        if (mounted) setLoading(false);
      }
    };

    load();
    return () => {
      mounted = false;
    };
  }, [item.blobId, item.driveFileId, item.type, item.name, setSafeSrc]);

  const handleManualLoad = async () => {
    if (!item.driveFileId) return;
    setError('');
    setLoading(true);
    try {
      const token = await ensureDriveToken();
      const fallbackMime = item.type === 'video' ? 'video/webm' : 'audio/webm';
      const blob = await downloadFileFromDrive(item.driveFileId, token, fallbackMime);
      const cacheKey = item.blobId || `drive_${item.driveFileId}`;
      await saveBlob(cacheKey, blob, {
        type: blob.type,
        mediaType: item.type,
        name: item.name,
      });
      setNeedsAuth(false);
      setSafeSrc(blob);
    } catch (err) {
      console.error('Manual Drive recording load error:', err);
      setError(err.message || 'Could not load recording from Google Drive.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteClick = () => {
    if (item.driveFileId) {
      const token = getStoredDriveToken();
      if (token) {
        deleteFileFromDrive(item.driveFileId, token);
      }
    }
    onDelete(item);
  };

  return (
    <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {item.type === 'video' ? (
            <Video size={15} className="text-amber-400 shrink-0" />
          ) : (
            <Mic size={15} className="text-emerald-400 shrink-0" />
          )}
          <span className="text-xs font-medium text-zinc-200 truncate">{item.name || 'Recording'}</span>
          {item.driveFileId && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] shrink-0">
              <Cloud size={10} /> Drive
            </span>
          )}
        </div>
        {onDelete && (
          <button
            type="button"
            onClick={handleDeleteClick}
            className="text-zinc-500 hover:text-red-400 p-1 rounded transition-colors"
            title="Delete recording"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-zinc-400 py-2">
          <Loader2 size={14} className="animate-spin text-amber-400" />
          <span>Loading media...</span>
        </div>
      ) : error ? (
        <div className="space-y-2">
          <p className="text-xs text-red-400">{error}</p>
          {item.driveFileId && (
            <button
              type="button"
              onClick={handleManualLoad}
              className="px-3 py-1.5 rounded-lg bg-[#1c202a] hover:bg-[#252936] text-zinc-200 text-xs font-medium"
            >
              Retry from Google Drive
            </button>
          )}
        </div>
      ) : needsAuth && !src ? (
        <button
          type="button"
          onClick={handleManualLoad}
          className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-bold transition-colors"
        >
          Load recording from Google Drive
        </button>
      ) : !src ? (
        <div className="text-xs text-zinc-500 py-1">
          Media stored on another device or cleared from browser.
        </div>
      ) : item.type === 'video' ? (
        <video src={src} controls className="w-full max-h-64 rounded-lg bg-black" />
      ) : (
        <audio src={src} controls className="w-full h-10" />
      )}
    </div>
  );
}

function MediaRecorderWidget({ onAddMedia }) {
  const [recordingMode, setRecordingMode] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [devices, setDevices] = useState({ audio: [], video: [] });
  const [selectedAudioId, setSelectedAudioId] = useState('');
  const [selectedVideoId, setSelectedVideoId] = useState('');

  const mediaRecorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const videoPreviewRef = useRef(null);

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const audio = list.filter((d) => d.kind === 'audioinput');
        const video = list.filter((d) => d.kind === 'videoinput');
        setDevices({ audio, video });
      })
      .catch(() => {});
  }, []);

  const stopTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopTracks();
  }, []);

  const getSupportedMimeType = (mode) => {
    if (typeof MediaRecorder === 'undefined') return '';
    const candidates =
      mode === 'video'
        ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
        : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
    for (const type of candidates) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  };

  const startRecording = async (mode) => {
    setErrorMsg('');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setErrorMsg('Browser media recording is not supported here. Use "Upload Clip" instead.');
      return;
    }
    try {
      const audioConstraint = {
        ...(selectedAudioId ? { deviceId: { exact: selectedAudioId } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      const videoConstraint =
        mode === 'video' ? (selectedVideoId ? { deviceId: { exact: selectedVideoId } } : true) : false;

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: audioConstraint,
        video: videoConstraint,
      });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = getSupportedMimeType(mode);
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        const blob = new Blob(chunksRef.current, {
          type: mimeType || (mode === 'video' ? 'video/webm' : 'audio/webm'),
        });
        // Okamžitě uvolni kameru/mikrofon, než se soubor nahraje na Disk
        stopTracks();
        setRecordingMode(null);
        setElapsed(0);
        setIsSaving(true);

        try {
          const timestamp = new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
          const displayName = `${mode === 'video' ? 'Video' : 'Audio'} Take (${timestamp})`;
          const saved = await savePracticeMedia(blob, mode);
          onAddMedia({ ...saved, name: displayName });

          if (auth?.currentUser && !saved.driveFileId) {
            setErrorMsg('Saved locally only — Google Drive upload was skipped or token expired.');
          }
        } catch (err) {
          console.error('Failed to save recording:', err);
          setErrorMsg('Failed to save recording.');
        } finally {
          setIsSaving(false);
        }
      };

      recorder.start();
      setRecordingMode(mode);
      setElapsed(0);
      timerRef.current = setInterval(() => setElapsed((s) => s + 1), 1000);

      if (mode === 'video') {
        setTimeout(() => {
          if (videoPreviewRef.current && streamRef.current) {
            videoPreviewRef.current.srcObject = streamRef.current;
          }
        }, 50);
      }
    } catch (err) {
      stopTracks();
      setErrorMsg(
        err.name === 'NotAllowedError'
          ? 'Microphone/camera permission denied. Allow access in browser settings or upload a file.'
          : 'Could not access microphone/camera. You can upload an audio or video file instead.'
      );
    }
  };

  const stopRecording = () => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg('');
    setIsSaving(true);
    try {
      const mode = file.type.startsWith('video/') ? 'video' : 'audio';
      const saved = await savePracticeMedia(file, mode);
      onAddMedia({ ...saved, name: file.name });

      if (auth?.currentUser && !saved.driveFileId) {
        setErrorMsg('Saved locally only — Google Drive upload was skipped or token expired.');
      }
    } catch (err) {
      console.error('Failed to upload media clip:', err);
      setErrorMsg('Failed to save uploaded clip.');
    } finally {
      setIsSaving(false);
    }
  };

  const fmtTime = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  return (
    <div className="space-y-2.5">
      {isSaving ? (
        <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-300">
          <Loader2 size={14} className="animate-spin shrink-0" />
          <span>Saving & syncing recording to Google Drive...</span>
        </div>
      ) : !recordingMode ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => startRecording('audio')}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#1c202a] hover:bg-[#252936] border border-[#2d3242] text-xs font-medium text-zinc-100 transition-colors"
            >
              <Mic size={14} className="text-emerald-400" />
              Record Audio
            </button>
            <button
              type="button"
              onClick={() => startRecording('video')}
              className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#1c202a] hover:bg-[#252936] border border-[#2d3242] text-xs font-medium text-zinc-100 transition-colors"
            >
              <Video size={14} className="text-amber-400" />
              Record Video
            </button>
            <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#1c202a] hover:bg-[#252936] border border-[#2d3242] text-xs font-medium text-zinc-100 cursor-pointer transition-colors">
              <Upload size={14} className="text-sky-400" />
              Upload Clip
              <input type="file" accept="audio/*,video/*" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>

          {(devices.audio.length > 1 || devices.video.length > 1) && (
            <div className="flex flex-wrap gap-2">
              {devices.audio.length > 1 && (
                <select
                  value={selectedAudioId}
                  onChange={(e) => setSelectedAudioId(e.target.value)}
                  className="bg-[#14161c] border border-[#252936] rounded-lg px-2 py-1 text-[11px] text-zinc-300 max-w-[180px]"
                >
                  <option value="">Default Mic</option>
                  {devices.audio.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Mic ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
              {devices.video.length > 1 && (
                <select
                  value={selectedVideoId}
                  onChange={(e) => setSelectedVideoId(e.target.value)}
                  className="bg-[#14161c] border border-[#252936] rounded-lg px-2 py-1 text-[11px] text-zinc-300 max-w-[180px]"
                >
                  <option value="">Default Camera</option>
                  {devices.video.map((d, i) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Camera ${i + 1}`}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="bg-red-500/10 border border-red-500/30 rounded-xl p-3 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-red-500 animate-pulse" />
              <span className="text-xs font-semibold text-red-300">
                Recording {recordingMode === 'video' ? 'Video' : 'Audio'} — {fmtTime(elapsed)}
              </span>
            </div>
            <button
              type="button"
              onClick={stopRecording}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500 hover:bg-red-600 text-white text-xs font-semibold transition-colors"
            >
              <Square size={12} className="fill-white" />
              Stop & Save
            </button>
          </div>
          {recordingMode === 'video' && (
            <video ref={videoPreviewRef} autoPlay muted playsInline className="w-full max-h-48 rounded-lg bg-black" />
          )}
        </div>
      )}
      {errorMsg && (
        <div className="flex items-start gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// 7. GUIDED PRACTICE SESSION WIZARD MODAL (TIMESTAMP-BASED ISOLATED TIMER!)
// ============================================================================
function GuidedSessionWizard({ dateKey, songs, metronome, onClose, onComplete, onUpdateSession }) {
  const [step, setStep] = useState('setup'); // 'setup' | 'active' | 'wrapup' | 'summary'
  const [selectedTemplateId, setSelectedTemplateId] = useState('quick30');
  const [phases, setPhases] = useState(() =>
    PRACTICE_TEMPLATES.quick30.phases.map((p) => ({
      ...p,
      id: uid(),
      completed: false,
      actualSeconds: 0,
      remainingSeconds: null,
    }))
  );
  const [guitarFocus, setGuitarFocus] = useState('Both');
  const [checklist, setChecklist] = useState({ tuned: false, ready: false, relaxed: false });

  // Active phase runner state
  const [activeIndex, setActiveIndex] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(180);
  const [activeElapsed, setActiveElapsed] = useState(0);
  const [timerRunning, setTimerRunning] = useState(false);
  const [showDrills, setShowDrills] = useState(false);
  const [selectedSongIds, setSelectedSongIds] = useState([]);
  const [sessionMedia, setSessionMedia] = useState([]);

  // Wrap-up journal state
  const [peakBpm, setPeakBpm] = useState(metronome.bpm);
  const [journalSubdivision, setJournalSubdivision] = useState(metronome.subdivision);
  const [problemSpots, setProblemSpots] = useState('');
  const [nextPlan, setNextPlan] = useState('');
  const [generalNotes, setGeneralNotes] = useState('');

  // Summary + AI Coach state
  const [savedSummary, setSavedSummary] = useState(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiFeedback, setAiFeedback] = useState(null);

  // CRITICAL BUG FIX: Store playChime in a ref and use timestamp-based delta interval
  // that ONLY depends on [step, timerRunning, activeIndex] — NEVER on metronome or beat ticks!
  const playChimeRef = useRef(metronome.playChime);
  useEffect(() => {
    playChimeRef.current = metronome.playChime;
  }, [metronome.playChime]);

  const endTimeRef = useRef(null);
  const phaseStartTimeRef = useRef(null);
  const secondsLeftRef = useRef(180);
  const activeElapsedRef = useRef(0);
  const chimePlayedRef = useRef(false);

  const getLivePhaseSnapshot = () => {
    const now = Date.now();
    let remaining = secondsLeftRef.current;
    let elapsed = activeElapsedRef.current;

    if (endTimeRef.current !== null) {
      const rawRem = Math.ceil((endTimeRef.current - now) / 1000);
      remaining = rawRem === 0 ? 0 : rawRem;
    }
    if (phaseStartTimeRef.current !== null) {
      elapsed = Math.max(0, Math.floor((now - phaseStartTimeRef.current) / 1000));
    }
    return { remaining, elapsed };
  };

  useEffect(() => {
    if (step !== 'active' || !timerRunning) {
      endTimeRef.current = null;
      phaseStartTimeRef.current = null;
      return;
    }

    const now = Date.now();
    endTimeRef.current = now + secondsLeftRef.current * 1000;
    phaseStartTimeRef.current = now - activeElapsedRef.current * 1000;

    const intervalId = setInterval(() => {
      if (endTimeRef.current === null || phaseStartTimeRef.current === null) return;
      const tickNow = Date.now();
      const rawRem = Math.ceil((endTimeRef.current - tickNow) / 1000);
      const remaining = rawRem === 0 ? 0 : rawRem;
      const elapsed = Math.max(0, Math.floor((tickNow - phaseStartTimeRef.current) / 1000));

      secondsLeftRef.current = remaining;
      activeElapsedRef.current = elapsed;
      setSecondsLeft(remaining);
      setActiveElapsed(elapsed);

      // Přehraj chime jednou při průchodu nulou, ale timer nech běžet do mínusu
      if (remaining <= 0 && !chimePlayedRef.current) {
        chimePlayedRef.current = true;
        playChimeRef.current?.();
      }
    }, 250);

    return () => clearInterval(intervalId);
    // Intentionally ONLY depends on step, timerRunning, activeIndex so metronome re-renders NEVER reset it
  }, [step, timerRunning, activeIndex]);

  const selectTemplate = (tid) => {
    setSelectedTemplateId(tid);
    const tpl = PRACTICE_TEMPLATES[tid];
    setPhases(
      tpl.phases.map((p) => ({
        ...p,
        id: uid(),
        completed: false,
        actualSeconds: 0,
        remainingSeconds: null,
      }))
    );
  };

  const startSession = () => {
    if (phases.length === 0) return;
    const firstSecs = Math.max(1, phases[0].minutes) * 60;
    setPhases((prev) =>
      prev.map((p) => ({ ...p, completed: false, actualSeconds: 0, remainingSeconds: null }))
    );
    endTimeRef.current = null;
    phaseStartTimeRef.current = null;
    secondsLeftRef.current = firstSecs;
    activeElapsedRef.current = 0;
    chimePlayedRef.current = false;

    setActiveIndex(0);
    setSecondsLeft(firstSecs);
    setActiveElapsed(0);
    setTimerRunning(true);
    setStep('active');
  };

  const toggleTimer = () => {
    if (timerRunning) {
      const { remaining, elapsed } = getLivePhaseSnapshot();
      endTimeRef.current = null;
      phaseStartTimeRef.current = null;
      secondsLeftRef.current = remaining;
      activeElapsedRef.current = elapsed;
      setSecondsLeft(remaining);
      setActiveElapsed(elapsed);
      setPhases((prev) =>
        prev.map((p, i) =>
          i === activeIndex ? { ...p, actualSeconds: elapsed, remainingSeconds: remaining } : p
        )
      );
      setTimerRunning(false);
    } else {
      setTimerRunning(true);
    }
  };

  const jumpToPhase = (idx) => {
    if (idx === activeIndex) return;
    const { remaining, elapsed } = getLivePhaseSnapshot();
    const updatedPhases = phases.map((p, i) =>
      i === activeIndex ? { ...p, actualSeconds: elapsed, remainingSeconds: remaining } : p
    );
    setPhases(updatedPhases);

    const targetPhase = updatedPhases[idx];
    const targetSecs =
      targetPhase.remainingSeconds != null
        ? targetPhase.remainingSeconds
        : Math.max(1, targetPhase.minutes) * 60;
    const targetElapsed = targetPhase.actualSeconds || 0;

    endTimeRef.current = null;
    phaseStartTimeRef.current = null;
    secondsLeftRef.current = targetSecs;
    activeElapsedRef.current = targetElapsed;
    chimePlayedRef.current = targetSecs <= 0;

    setTimerRunning(false);
    setActiveIndex(idx);
    setSecondsLeft(targetSecs);
    setActiveElapsed(targetElapsed);
  };

  const addOneMinute = () => {
    const { remaining } = getLivePhaseSnapshot();
    const nextSecs = remaining + 60;
    if (endTimeRef.current !== null) {
      endTimeRef.current += 60 * 1000;
    }
    secondsLeftRef.current = nextSecs;
    if (nextSecs > 0) {
      chimePlayedRef.current = false;
    }
    setSecondsLeft(nextSecs);
    setPhases((prev) =>
      prev.map((p, i) => (i === activeIndex ? { ...p, remainingSeconds: nextSecs } : p))
    );
  };

  const resetCurrentPhaseTimer = () => {
    const resetSecs = Math.max(1, phases[activeIndex].minutes) * 60;
    setTimerRunning(false);
    endTimeRef.current = null;
    phaseStartTimeRef.current = null;
    secondsLeftRef.current = resetSecs;
    activeElapsedRef.current = 0;
    chimePlayedRef.current = false;

    setSecondsLeft(resetSecs);
    setActiveElapsed(0);
    setPhases((prev) =>
      prev.map((p, i) =>
        i === activeIndex ? { ...p, actualSeconds: 0, remainingSeconds: null } : p
      )
    );
  };

  const completeCurrentAndNext = (markCompleted = true) => {
    const { remaining, elapsed } = getLivePhaseSnapshot();
    const updatedPhases = phases.map((p, i) =>
      i === activeIndex
        ? {
            ...p,
            completed: markCompleted ? true : p.completed,
            actualSeconds: elapsed,
            remainingSeconds: remaining,
          }
        : p
    );
    setPhases(updatedPhases);

    if (activeIndex < phases.length - 1) {
      const nextIdx = activeIndex + 1;
      const nextPhase = updatedPhases[nextIdx];
      const nextSecs =
        nextPhase.remainingSeconds != null
          ? nextPhase.remainingSeconds
          : Math.max(1, nextPhase.minutes) * 60;
      const nextElapsed = nextPhase.actualSeconds || 0;

      endTimeRef.current = null;
      phaseStartTimeRef.current = null;
      secondsLeftRef.current = nextSecs;
      activeElapsedRef.current = nextElapsed;
      chimePlayedRef.current = nextSecs <= 0;

      setActiveIndex(nextIdx);
      setSecondsLeft(nextSecs);
      setActiveElapsed(nextElapsed);
      setTimerRunning(true);
    } else {
      endTimeRef.current = null;
      phaseStartTimeRef.current = null;
      secondsLeftRef.current = remaining;
      activeElapsedRef.current = elapsed;

      setTimerRunning(false);
      setPeakBpm(metronome.bpm);
      setJournalSubdivision(metronome.subdivision);
      setStep('wrapup');
    }
  };

  const movePhase = (idx, dir) => {
    const target = idx + dir;
    if (target < 0 || target >= phases.length) return;
    const copy = [...phases];
    [copy[idx], copy[target]] = [copy[target], copy[idx]];
    setPhases(copy);
  };

  const getPhaseActualSeconds = (p, idx) =>
    step === 'active' && idx === activeIndex ? activeElapsed : p.actualSeconds || 0;

  const getPhaseEffectiveSeconds = (p, idx) =>
    Math.max((Number(p.minutes) || 0) * 60, getPhaseActualSeconds(p, idx));

  const completedCount = phases.filter((p) => p.completed).length;
  const plannedMinutes = phases.reduce((sum, p) => sum + (Number(p.minutes) || 0), 0);
  const effectiveTotalSeconds = phases.reduce(
    (sum, p, idx) => sum + getPhaseEffectiveSeconds(p, idx),
    0
  );
  const totalMinutes = Math.round(effectiveTotalSeconds / 60);
  const overtimeMinutes = Math.max(0, totalMinutes - plannedMinutes);
  const checklistBonus = checklist.tuned && checklist.ready && checklist.relaxed ? 15 : 0;

  const calculateXp = () => {
    let xp = totalMinutes * 2 + checklistBonus;
    if (completedCount === phases.length && phases.length > 0) xp += 30;
    if (sessionMedia.length > 0) xp += 25;
    if (problemSpots.trim() || nextPlan.trim() || generalNotes.trim()) xp += 15;
    return xp;
  };

  const journalNps = (((Number(peakBpm) || 0) * (Number(journalSubdivision) || 1)) / 60).toFixed(2);

  const handleFinishSession = async (withAICoach = false) => {
    const xpEarned = calculateXp();
    const finalPhases = phases.map((p, idx) => {
      const planned = Number(p.minutes) || 0;
      const actualSec = getPhaseActualSeconds(p, idx);
      const effectiveMinutes = Math.round(Math.max(planned * 60, actualSec) / 60);
      return {
        name: p.name,
        minutes: effectiveMinutes,
        plannedMinutes: planned,
        actualSeconds: actualSec,
        completed: p.completed,
        notes: p.notes,
      };
    });

    const logEntry = {
      id: `log_${uid()}`,
      date: dateKey,
      templateName: PRACTICE_TEMPLATES[selectedTemplateId]?.name || 'Custom Session',
      guitarFocus,
      totalMinutes,
      plannedMinutes,
      xpEarned,
      peakBpm: Number(peakBpm) || 0,
      subdivision: Number(journalSubdivision) || 1,
      nps: journalNps,
      phases: finalPhases,
      songIds: selectedSongIds,
      journal: {
        problemSpots: problemSpots.trim(),
        nextPlan: nextPlan.trim(),
        notes: generalNotes.trim(),
      },
      media: sessionMedia,
      aiFeedback: null,
      createdAt: Date.now(),
    };

    onComplete(logEntry);
    setSavedSummary({ logId: logEntry.id, totalMinutes, completedCount, totalPhases: phases.length, xpEarned });
    setStep('summary');

    if (withAICoach) {
      setAiLoading(true);
      setAiError('');
      try {
        const songTitles = selectedSongIds
          .map((sid) => songs.find((s) => s.id === sid)?.title)
          .filter(Boolean);
        const feedback = await requestAICoachFeedback({ logEntry, songTitles });
        setAiFeedback(feedback);
        onUpdateSession(logEntry.id, { ...logEntry, aiFeedback: feedback });
      } catch (err) {
        setAiError(err.message || 'Could not reach AI Coach right now. You can retry from the Calendar.');
      } finally {
        setAiLoading(false);
      }
    }
  };

  const fmtTimer = (s) => {
    const isNeg = s < 0;
    const abs = Math.abs(s);
    const mins = Math.floor(abs / 60);
    const secs = abs % 60;
    return `${isNeg ? '-' : ''}${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };
  const currentPhase = phases[activeIndex];

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="bg-[#14161c] border border-[#252936] rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#252936] bg-[#101218]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Sparkles size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">Guided Practice Session</h2>
              <p className="text-xs text-zinc-400">
                Session Date: <span className="text-zinc-200 font-medium">{dateKey}</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-[#252936] transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* STEP 0: SETUP & PRE-FLIGHT */}
          {step === 'setup' && (
            <>
              <div className="space-y-2.5">
                <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  1. Choose Practice Template
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {Object.values(PRACTICE_TEMPLATES).map((tpl) => {
                    const active = selectedTemplateId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => selectTemplate(tpl.id)}
                        className={`text-left p-3.5 rounded-xl border transition-all ${
                          active
                            ? 'bg-amber-500/10 border-amber-500/60 shadow-lg shadow-amber-500/5'
                            : 'bg-[#0c0d10] border-[#252936] hover:border-zinc-600'
                        }`}
                      >
                        <div className="text-sm font-semibold text-white">{tpl.name}</div>
                        <div className="text-xs text-zinc-400 mt-1 line-clamp-2">{tpl.description}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Customize Phases */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    2. Customize Phases ({totalMinutes} min total)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setPhases((prev) => [...prev, { id: uid(), name: 'New Phase', minutes: 5, notes: '', completed: false }])
                    }
                    className="flex items-center gap-1 text-xs font-medium text-amber-400 hover:text-amber-300"
                  >
                    <Plus size={14} /> Add Phase
                  </button>
                </div>
                <div className="space-y-2">
                  {phases.map((p, idx) => (
                    <div
                      key={p.id}
                      className="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-[#0c0d10] border border-[#252936] rounded-xl p-2.5"
                    >
                      <div className="flex flex-col">
                        <button
                          type="button"
                          onClick={() => movePhase(idx, -1)}
                          disabled={idx === 0}
                          className="text-zinc-500 hover:text-white disabled:opacity-20"
                        >
                          <ChevronUp size={14} />
                        </button>
                        <button
                          type="button"
                          onClick={() => movePhase(idx, 1)}
                          disabled={idx === phases.length - 1}
                          className="text-zinc-500 hover:text-white disabled:opacity-20"
                        >
                          <ChevronDown size={14} />
                        </button>
                      </div>
                      <input
                        type="text"
                        value={p.name}
                        onChange={(e) =>
                          setPhases((prev) => prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)))
                        }
                        className="flex-1 min-w-[120px] bg-[#14161c] border border-[#252936] rounded-lg px-2.5 py-1.5 text-sm text-white focus:border-amber-500 focus:outline-none"
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={120}
                          value={p.minutes}
                          onChange={(e) =>
                            setPhases((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, minutes: Math.max(1, Number(e.target.value) || 1) } : x))
                            )
                          }
                          className="w-16 bg-[#14161c] border border-[#252936] rounded-lg px-2 py-1.5 text-sm text-center text-white focus:border-amber-500 focus:outline-none"
                        />
                        <span className="text-xs text-zinc-400">min</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPhases((prev) => prev.filter((_, i) => i !== idx))}
                        disabled={phases.length <= 1}
                        className="p-1.5 text-zinc-500 hover:text-red-400 disabled:opacity-20"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Focus & Pre-Flight Checklist */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-2.5">
                  <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Guitar Focus</div>
                  <div className="flex gap-2">
                    {['Acoustic', 'Electric', 'Both'].map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setGuitarFocus(g)}
                        className={`flex-1 py-2 rounded-lg text-xs font-semibold border transition-colors ${
                          guitarFocus === g
                            ? 'bg-amber-500 text-zinc-950 border-amber-500'
                            : 'bg-[#14161c] text-zinc-300 border-[#252936] hover:border-zinc-500'
                        }`}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                      <ListChecks size={14} className="text-emerald-400" /> Pre-Session Checklist
                    </span>
                    <span className={`text-[11px] font-bold ${checklistBonus ? 'text-emerald-400' : 'text-zinc-500'}`}>
                      +15 XP Bonus
                    </span>
                  </div>
                  {[
                    { key: 'tuned', label: 'Guitar tuned accurately' },
                    { key: 'ready', label: 'Metronome & recorder ready' },
                    { key: 'relaxed', label: 'Posture, shoulders & hands relaxed' },
                  ].map((item) => (
                    <label key={item.key} className="flex items-center gap-2.5 text-xs text-zinc-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checklist[item.key]}
                        onChange={(e) => setChecklist((c) => ({ ...c, [item.key]: e.target.checked }))}
                        className="rounded border-zinc-600 accent-emerald-500"
                      />
                      <span className={checklist[item.key] ? 'line-through text-zinc-500' : ''}>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </>
          )}

          {/* STEP 1: ACTIVE SESSION RUNNER */}
          {step === 'active' && currentPhase && (
            <div className="space-y-5">
              {/* Visual Phase Stepper */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {phases.map((p, idx) => {
                  const isCurrent = idx === activeIndex;
                  const extraSecs = Math.max(0, getPhaseActualSeconds(p, idx) - (Number(p.minutes) || 0) * 60);
                  const extraMin = Math.round(extraSecs / 60);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => jumpToPhase(idx)}
                      className={`shrink-0 flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${
                        isCurrent
                          ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                          : p.completed
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-[#0c0d10] border-[#252936] text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {p.completed ? <CheckCircle2 size={13} /> : <span>{idx + 1}.</span>}
                      <span>{p.name}</span>
                      <span className="opacity-60">
                        ({p.minutes}m{extraMin > 0 ? ` +${extraMin}m` : ''})
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Timer & Controls Card */}
              <div className="bg-[#0c0d10] border border-[#252936] rounded-2xl p-5 flex flex-col md:flex-row items-center justify-between gap-5">
                <div className="text-center md:text-left">
                  <div className="text-xs font-semibold uppercase tracking-wider text-amber-400">
                    Phase {activeIndex + 1} of {phases.length}
                  </div>
                  <h3 className="text-2xl font-bold text-white mt-0.5">{currentPhase.name}</h3>
                  <div className="text-xs text-zinc-400 mt-1 flex flex-wrap items-center justify-center md:justify-start gap-x-3 gap-y-0.5">
                    <span>
                      Session Time: <span className="text-zinc-200 font-semibold">{totalMinutes} min</span>
                      {overtimeMinutes > 0 && (
                        <span className="text-amber-400 font-semibold"> (+{overtimeMinutes}m overtime)</span>
                      )}
                    </span>
                    <span>
                      Estimated XP: <span className="text-emerald-400 font-semibold">+{calculateXp()} XP</span>
                    </span>
                  </div>
                </div>

                <div className="flex flex-col items-center gap-3">
                  <div className="text-center">
                    <div
                      className={`font-mono text-5xl font-bold tracking-tight transition-colors ${
                        secondsLeft < 0 ? 'text-amber-400' : 'text-white'
                      }`}
                    >
                      {fmtTimer(secondsLeft)}
                    </div>
                    {secondsLeft < 0 && (
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-400/90 mt-1">
                        Overtime • counted in total time
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={toggleTimer}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold text-xs transition-colors"
                    >
                      {timerRunning ? <Pause size={14} /> : <Play size={14} />}
                      {timerRunning ? 'Pause' : 'Start'}
                    </button>
                    <button
                      type="button"
                      onClick={resetCurrentPhaseTimer}
                      className="px-3 py-2 rounded-xl bg-[#1c202a] hover:bg-[#252936] text-zinc-200 text-xs font-medium"
                      title="Reset phase timer"
                    >
                      <RotateCcw size={14} />
                    </button>
                    <button
                      type="button"
                      onClick={addOneMinute}
                      className="px-3 py-2 rounded-xl bg-[#1c202a] hover:bg-[#252936] text-zinc-200 text-xs font-medium"
                    >
                      +1 min
                    </button>
                    <button
                      type="button"
                      onClick={() => completeCurrentAndNext(false)}
                      className="px-3 py-2 rounded-xl bg-[#1c202a] hover:bg-[#252936] text-zinc-400 hover:text-white text-xs font-medium"
                    >
                      Skip
                    </button>
                    <button
                      type="button"
                      onClick={() => completeCurrentAndNext(true)}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-semibold text-xs transition-colors"
                    >
                      <Check size={14} />
                      {activeIndex < phases.length - 1 ? 'Complete Phase' : 'Finish & Wrap Up'}
                    </button>
                  </div>
                </div>
              </div>

              {/* Phase Notes + Quick Metronome Row */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Phase Focus Notes
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowDrills((d) => !d)}
                      className="text-xs font-medium text-amber-400 hover:text-amber-300 flex items-center gap-1"
                    >
                      <BookOpen size={13} /> {showDrills ? 'Hide Drills' : 'Suggested Drills'}
                    </button>
                  </div>
                  <textarea
                    rows={3}
                    value={currentPhase.notes}
                    onChange={(e) =>
                      setPhases((prev) =>
                        prev.map((p, i) => (i === activeIndex ? { ...p, notes: e.target.value } : p))
                      )
                    }
                    className="w-full bg-[#14161c] border border-[#252936] rounded-lg p-2.5 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none"
                  />
                  {showDrills && (
                    <div className="max-h-44 overflow-y-auto space-y-2 pt-1">
                      {DRILL_IDEAS.map((drill) => (
                        <div
                          key={drill.title}
                          onClick={() =>
                            setPhases((prev) =>
                              prev.map((p, i) =>
                                i === activeIndex ? { ...p, notes: `${drill.title} (${drill.bpm}): ${drill.desc}` } : p
                              )
                            )
                          }
                          className="p-2.5 rounded-lg bg-[#14161c] border border-[#252936] hover:border-amber-500/50 cursor-pointer transition-colors"
                        >
                          <div className="flex items-center justify-between text-xs font-semibold text-amber-300">
                            <span>{drill.title}</span>
                            <span className="text-zinc-500">{drill.bpm}</span>
                          </div>
                          <p className="text-[11px] text-zinc-400 mt-1">{drill.desc}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Concurrent Metronome (runs smoothly alongside timer) */}
                <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-zinc-400 flex items-center gap-1.5">
                      <Activity size={14} className="text-amber-400" /> Concurrent Metronome
                    </span>
                    <span className="text-xs font-mono text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded">
                      {metronome.nps} NPS
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => metronome.setBpm(metronome.bpm - 5)}
                        className="px-2 py-1.5 rounded-lg bg-[#14161c] border border-[#252936] text-xs text-zinc-300 hover:text-white"
                      >
                        -5
                      </button>
                      <button
                        type="button"
                        onClick={() => metronome.setBpm(metronome.bpm - 1)}
                        className="px-2 py-1.5 rounded-lg bg-[#14161c] border border-[#252936] text-xs text-zinc-300 hover:text-white"
                      >
                        -1
                      </button>
                      <span className="font-mono text-2xl font-bold text-white w-14 text-center">
                        {metronome.bpm}
                      </span>
                      <button
                        type="button"
                        onClick={() => metronome.setBpm(metronome.bpm + 1)}
                        className="px-2 py-1.5 rounded-lg bg-[#14161c] border border-[#252936] text-xs text-zinc-300 hover:text-white"
                      >
                        +1
                      </button>
                      <button
                        type="button"
                        onClick={() => metronome.setBpm(metronome.bpm + 5)}
                        className="px-2 py-1.5 rounded-lg bg-[#14161c] border border-[#252936] text-xs text-zinc-300 hover:text-white"
                      >
                        +5
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={metronome.toggleMetronome}
                      className={`px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                        metronome.isPlaying
                          ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                          : 'bg-amber-500 text-zinc-950'
                      }`}
                    >
                      {metronome.isPlaying ? <Square size={12} className="fill-current" /> : <Play size={12} />}
                      {metronome.isPlaying ? 'Stop' : 'Play'}
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {[
                      { val: 1, label: '1/4' },
                      { val: 2, label: '1/8' },
                      { val: 3, label: 'Triplet' },
                      { val: 4, label: '1/16' },
                    ].map((sub) => (
                      <button
                        key={sub.val}
                        type="button"
                        onClick={() => metronome.setSubdivision(sub.val)}
                        className={`flex-1 py-1 rounded-lg text-[11px] font-medium border ${
                          metronome.subdivision === sub.val
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-[#14161c] border-[#252936] text-zinc-400'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Linked Songs Selector */}
              <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-2.5">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Songs Practiced This Session (auto-updates Last Played)
                </div>
                <div className="flex flex-wrap gap-2">
                  {songs.map((song) => {
                    const selected = selectedSongIds.includes(song.id);
                    return (
                      <button
                        key={song.id}
                        type="button"
                        onClick={() =>
                          setSelectedSongIds((prev) =>
                            selected ? prev.filter((id) => id !== song.id) : [...prev, song.id]
                          )
                        }
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                          selected
                            ? 'bg-emerald-500/20 border-emerald-500 text-emerald-300'
                            : 'bg-[#14161c] border-[#252936] text-zinc-300 hover:border-zinc-500'
                        }`}
                      >
                        {selected && <Check size={12} className="inline mr-1" />}
                        {song.title}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Built-in Recorder & Upload */}
              <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-3">
                <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Audio / Video Recording (+25 XP & AI Coach Analysis)
                </div>
                <MediaRecorderWidget
                  onAddMedia={(item) => setSessionMedia((prev) => [...prev, item])}
                />
                {sessionMedia.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                    {sessionMedia.map((m) => (
                      <MediaAttachmentPlayer
                        key={m.id}
                        item={m}
                        onDelete={async (item) => {
                          await deleteBlob(item.blobId);
                          if (item.driveFileId) deleteFileFromDrive(item.driveFileId, getStoredDriveToken())
                          setSessionMedia((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* STEP 2: WRAP-UP JOURNAL */}
          {step === 'wrapup' && (
            <div className="space-y-4">
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-emerald-300">End-of-Session Journal</h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Save your log or send it (along with your recording) to the AI Guitar Coach for instant feedback.
                  </p>
                </div>
                <div className="flex items-center gap-5 text-right">
                  <div>
                    <div className="text-xs text-zinc-400">Total Time</div>
                    <div className="text-lg font-bold text-white">
                      {totalMinutes} min
                      {overtimeMinutes > 0 && (
                        <span className="text-xs font-semibold text-amber-400 ml-1">(+{overtimeMinutes}m)</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-zinc-400">Total XP</div>
                    <div className="text-lg font-bold text-amber-400">+{calculateXp()} XP</div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Peak Clean BPM</label>
                  <input
                    type="number"
                    value={peakBpm}
                    onChange={(e) => setPeakBpm(e.target.value)}
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Subdivision</label>
                  <select
                    value={journalSubdivision}
                    onChange={(e) => setJournalSubdivision(Number(e.target.value))}
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  >
                    <option value={1}>Quarter (1/beat)</option>
                    <option value={2}>Eighth (2/beat)</option>
                    <option value={3}>Triplet (3/beat)</option>
                    <option value={4}>Sixteenth (4/beat)</option>
                  </select>
                </div>
                <div className="bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 flex flex-col justify-center">
                  <span className="text-[11px] text-zinc-400">Calculated Speed</span>
                  <span className="font-mono text-base font-bold text-emerald-400">{journalNps} Notes / Sec</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">What Went Wrong / Problem Spots</label>
                <textarea
                  rows={2}
                  value={problemSpots}
                  onChange={(e) => setProblemSpots(e.target.value)}
                  placeholder="Which bars, transitions, or techniques felt tense or messy?"
                  className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Plan for Tomorrow</label>
                  <input
                    type="text"
                    value={nextPlan}
                    onChange={(e) => setNextPlan(e.target.value)}
                    placeholder="e.g. Start with 5m barre drill at 60 BPM..."
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">General Notes</label>
                  <input
                    type="text"
                    value={generalNotes}
                    onChange={(e) => setGeneralNotes(e.target.value)}
                    placeholder="Tone, rhythm, hand comfort..."
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: CELEBRATORY SUMMARY + AI COACH REPORT */}
          {step === 'summary' && savedSummary && (
            <div className="py-4 space-y-5">
              <div className="text-center space-y-3">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400">
                  <Award size={30} />
                </div>
                <div>
                  <h3 className="text-2xl font-bold text-white">Session Saved!</h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Logged to <span className="text-zinc-200">{dateKey}</span> and synced to cloud.
                  </p>
                </div>
                <div className="grid grid-cols-3 gap-3 max-w-md mx-auto">
                  <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3">
                    <div className="text-xl font-bold text-white">{savedSummary.totalMinutes}m</div>
                    <div className="text-[11px] text-zinc-400">Practiced</div>
                  </div>
                  <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3">
                    <div className="text-xl font-bold text-emerald-400">
                      {savedSummary.completedCount}/{savedSummary.totalPhases}
                    </div>
                    <div className="text-[11px] text-zinc-400">Phases</div>
                  </div>
                  <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3">
                    <div className="text-xl font-bold text-amber-400">+{savedSummary.xpEarned}</div>
                    <div className="text-[11px] text-zinc-400">XP Gained</div>
                  </div>
                </div>
              </div>

              {aiError && (
                <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-xl p-3">
                  {aiError}
                </div>
              )}

              <AICoachReportCard feedback={aiFeedback} isLoading={aiLoading} />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#252936] bg-[#101218] flex flex-wrap items-center justify-between gap-2">
          {step === 'setup' && (
            <>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={startSession}
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition-colors"
              >
                <Play size={14} className="fill-zinc-950" />
                Start Guided Session
              </button>
            </>
          )}
          {step === 'active' && (
            <>
              <button
                type="button"
                onClick={() => {
                  setTimerRunning(false);
                  setStep('setup');
                }}
                className="px-3 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white"
              >
                ← Back to Setup
              </button>
              <button
                type="button"
                onClick={() => {
                  setTimerRunning(false);
                  setPeakBpm(metronome.bpm);
                  setJournalSubdivision(metronome.subdivision);
                  setStep('wrapup');
                }}
                className="px-4 py-2 rounded-xl bg-[#252936] hover:bg-[#323849] text-white text-xs font-semibold"
              >
                Skip to Wrap-Up →
              </button>
            </>
          )}
          {step === 'wrapup' && (
            <>
              <button
                type="button"
                onClick={() => setStep('active')}
                className="px-3 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white"
              >
                ← Back to Session
              </button>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleFinishSession(false)}
                  className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#252936] hover:bg-[#323849] text-white font-semibold text-xs transition-colors"
                >
                  <Save size={14} />
                  Save Log Only
                </button>
                <button
                  type="button"
                  onClick={() => handleFinishSession(true)}
                  className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-zinc-950 font-bold text-xs transition-all"
                >
                  <Brain size={14} />
                  Save & Get AI Coach Feedback
                </button>
              </div>
            </>
          )}
          {step === 'summary' && (
            <div className="w-full flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="px-6 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs"
              >
                Done
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 8. SONG DETAIL MODAL (WITH 0-5 STAR TIERS & GOOGLE DRIVE PDF SYNC)
// ============================================================================
function SongDetailModal({ song, isNew, metronome, onSave, onDelete, onClose }) {
  const [draft, setDraft] = useState(() =>
    song
      ? JSON.parse(JSON.stringify(song))
      : {
          id: `song_${uid()}`,
          title: '',
          artist: '',
          guitarType: 'Acoustic',
          status: 'Planned',
          tuning: 'Standard E',
          tags: [],
          rating: 0,
          lastPlayed: null,
          tiers: createDefaultTiers(),
        }
  );
  const [activeTier, setActiveTier] = useState(song ? song.rating : 1);
  const [tagInput, setTagInput] = useState((song?.tags || []).join(', '));
  const [newLinkLabel, setNewLinkLabel] = useState('');
  const [newLinkUrl, setNewLinkUrl] = useState('');
  const [pdfObjectUrl, setPdfObjectUrl] = useState(null);
  const [pdfBlob, setPdfBlob] = useState(null);
  const [pdfExpanded, setPdfExpanded] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Google Drive PDF sync states
  const [pdfBusy, setPdfBusy] = useState(false);
  const [pdfError, setPdfError] = useState('');
  const [needsDriveAuth, setNeedsDriveAuth] = useState(false);

  const currentTier = draft.tiers?.[activeTier] || createDefaultTiers()[activeTier];

  useEffect(() => {
    let objUrl = null;
    let mounted = true;
    setPdfObjectUrl(null);
    setPdfError('');
    setPdfBlob(null);
    setNeedsDriveAuth(false);

    const loadPdf = async () => {
      const cacheKey = currentTier.pdfBlobId || (currentTier.driveFileId ? `drive_${currentTier.driveFileId}` : null);

      // 1) Try local IndexedDB cache first (instant & offline-friendly)
      if (cacheKey) {
        const rec = await getBlob(cacheKey);
        if (mounted && rec?.blob) {
          objUrl = URL.createObjectURL(rec.blob);
          setPdfBlob(rec.blob);
          setPdfObjectUrl(objUrl);
          return;
        }
      }

      // 2) If not cached locally, try fetching from Google Drive if token is active
      if (currentTier.driveFileId) {
        const token = getStoredDriveToken();
        if (!token) {
          if (mounted) setNeedsDriveAuth(true);
          return;
        }
        try {
          if (mounted) setPdfBusy(true);
          const blob = await downloadPdfFromDrive(currentTier.driveFileId, token);
          await saveBlob(cacheKey, blob, {
            name: currentTier.pdfName || 'sheet-music.pdf',
            type: 'application/pdf',
          });
          if (mounted) {
            objUrl = URL.createObjectURL(blob);
            setPdfBlob(blob);
            setPdfObjectUrl(objUrl);
          }
        } catch (err) {
          if (!mounted) return;
          if (err.message === 'DRIVE_TOKEN_EXPIRED') {
            setNeedsDriveAuth(true);
          } else {
            console.error('Drive PDF load error:', err);
            setPdfError('Could not load PDF from Google Drive.');
          }
        } finally {
          if (mounted) setPdfBusy(false);
        }
      }
    };

    loadPdf();

    return () => {
      mounted = false;
      if (objUrl) URL.revokeObjectURL(objUrl);
    };
  }, [activeTier, currentTier.pdfBlobId, currentTier.driveFileId]);

  const updateTier = (patch) => {
    setDraft((prev) => ({
      ...prev,
      tiers: {
        ...prev.tiers,
        [activeTier]: {
          ...(prev.tiers?.[activeTier] || createDefaultTiers()[activeTier]),
          ...patch,
        },
      },
    }));
  };

  const buildPendingLink = () => {
    const trimmedUrl = newLinkUrl.trim();
    if (!trimmedUrl) return null;
    const url = /^https?:\/\//i.test(trimmedUrl) ? trimmedUrl : `https://${trimmedUrl}`;
    const label = newLinkLabel.trim() || url.replace(/^https?:\/\//i, '').split('/')[0];
    return { id: uid(), label, url };
  };

  const handleAddLink = () => {
    const link = buildPendingLink();
    if (!link) return;
    updateTier({
      links: [...(currentTier.links || []), link],
    });
    setNewLinkLabel('');
    setNewLinkUrl('');
  };

  const handleLoadFromDrive = async () => {
    if (!currentTier.driveFileId) return;
    setPdfError('');
    setPdfBusy(true);
    try {
      const token = await ensureDriveToken();
      const blob = await downloadPdfFromDrive(currentTier.driveFileId, token);
      const cacheKey = currentTier.pdfBlobId || `drive_${currentTier.driveFileId}`;
      await saveBlob(cacheKey, blob, {
        name: currentTier.pdfName || 'sheet-music.pdf',
        type: 'application/pdf',
      });
      setNeedsDriveAuth(false);
      setPdfBlob(blob);
      setPdfObjectUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(blob);
      });
    } catch (err) {
      console.error('Manual Drive PDF fetch error:', err);
      setPdfError(err.message || 'Failed to load PDF from Google Drive.');
    } finally {
      setPdfBusy(false);
    }
  };

  const handlePdfUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPdfError('');
    setPdfBusy(true);

    try {
      // Grab/refresh Drive token first while user gesture is fresh (if signed in)
      let driveToken = null;
      if (auth?.currentUser) {
        try {
          driveToken = await ensureDriveToken();
        } catch (authErr) {
          console.warn('Drive auth skipped, saving locally:', authErr);
          setPdfError('Saved locally only (Google Drive sign-in was cancelled or blocked).');
        }
      }

      // Clean up old local blob & old Drive file if replacing
      if (currentTier.pdfBlobId) {
        await deleteBlob(currentTier.pdfBlobId);
      }
      if (currentTier.driveFileId && driveToken) {
        await deletePdfFromDrive(currentTier.driveFileId, driveToken);
      }

      // Upload to Google Drive when token is available
      let driveFileId = null;
      if (driveToken) {
        try {
          const uploaded = await uploadPdfToDrive(file, driveToken);
          driveFileId = uploaded.id;
        } catch (upErr) {
          if (upErr.message === 'DRIVE_TOKEN_EXPIRED') {
            const freshToken = await ensureDriveToken();
            const uploaded = await uploadPdfToDrive(file, freshToken);
            driveFileId = uploaded.id;
          } else {
            console.error('Drive upload error:', upErr);
            setPdfError(`Saved locally, Drive sync failed: ${upErr.message}`);
          }
        }
      }

      const blobId = driveFileId ? `drive_${driveFileId}` : `pdf_${uid()}`;
      await saveBlob(blobId, file, { name: file.name, type: 'application/pdf' });

      updateTier({
        pdfBlobId: blobId,
        driveFileId: driveFileId || null,
        pdfName: file.name,
        pdfUrl: '',
      });
    } catch (err) {
      console.error('PDF upload error:', err);
      setPdfError(err.message || 'Failed to upload PDF.');
    } finally {
      setPdfBusy(false);
    }
  };

const handleRemovePdf = async () => {
    const cacheKey = currentTier.pdfBlobId || (currentTier.driveFileId ? `drive_${currentTier.driveFileId}` : null);
    if (cacheKey) {
      await deleteBlob(cacheKey);
    }
    if (currentTier.driveFileId) {
      const token = getStoredDriveToken();
      if (token) {
        await deletePdfFromDrive(currentTier.driveFileId, token);
      }
    }
    setNeedsDriveAuth(false);
    setPdfError('');
    setPdfObjectUrl(null);
    setPdfBlob(null);
    updateTier({ pdfBlobId: null, driveFileId: null, pdfName: '', pdfUrl: '' });
  };

  const handleSave = () => {
    if (!draft.title.trim()) return;
    const cleanedTags = tagInput
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    // Auto-include a typed link even if user forgot to press "+ Add Link"
    const pendingLink = buildPendingLink();
    const finalTiers = { ...draft.tiers };
    if (pendingLink) {
      const tierObj = finalTiers[activeTier] || createDefaultTiers()[activeTier];
      finalTiers[activeTier] = {
        ...tierObj,
        links: [...(tierObj.links || []), pendingLink],
      };
    }

    onSave({
      ...draft,
      title: draft.title.trim(),
      artist: draft.artist.trim(),
      tags: cleanedTags,
      tiers: finalTiers,
    });
  };

  const activePdfSrc = pdfObjectUrl || currentTier.pdfUrl;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-2 sm:p-5 overflow-y-auto">
      <div
        className={`bg-[#14161c] border border-[#252936] rounded-2xl w-full ${
          pdfExpanded ? 'max-w-7xl h-[95vh]' : 'max-w-5xl max-h-[92vh]'
        } flex flex-col shadow-2xl overflow-hidden transition-all`}
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#252936] bg-[#101218]">
          <div className="flex items-center gap-3 min-w-0">
            <Music size={20} className="text-amber-400 shrink-0" />
            <h2 className="text-base font-bold text-white truncate">
              {isNew ? 'Add New Song' : draft.title || 'Edit Song'}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {!isNew && !confirmDelete && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="p-2 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                title="Delete Song"
              >
                <Trash2 size={16} />
              </button>
            )}
            {confirmDelete && (
              <div className="flex items-center gap-1.5 bg-red-500/15 border border-red-500/40 px-2.5 py-1 rounded-lg">
                <span className="text-xs text-red-300">Delete?</span>
                <button
                  type="button"
                  onClick={() => onDelete(draft.id)}
                  className="text-xs font-bold text-red-400 hover:underline"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="text-xs text-zinc-400 hover:text-white ml-1"
                >
                  No
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg text-zinc-400 hover:text-white hover:bg-[#252936]"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Metadata Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Song Title *</label>
              <input
                type="text"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                placeholder="e.g. Wish You Were Here"
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Artist</label>
              <input
                type="text"
                value={draft.artist}
                onChange={(e) => setDraft({ ...draft, artist: e.target.value })}
                placeholder="e.g. Pink Floyd"
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Tuning</label>
              <input
                type="text"
                value={draft.tuning}
                onChange={(e) => setDraft({ ...draft, tuning: e.target.value })}
                placeholder="Standard E, Drop D..."
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Instrument</label>
              <select
                value={draft.guitarType}
                onChange={(e) => setDraft({ ...draft, guitarType: e.target.value })}
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                <option value="Acoustic">Acoustic</option>
                <option value="Electric">Electric</option>
                <option value="Both">Both</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Kanban Status</label>
              <select
                value={draft.status}
                onChange={(e) => setDraft({ ...draft, status: e.target.value })}
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                <option value="Planned">Planned</option>
                <option value="Learning">Learning</option>
                <option value="Learned">Learned</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Tags</label>
              <input
                type="text"
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                placeholder="rock, barre, solo"
                className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1">Current Mastery</label>
              <div className="h-[38px] flex items-center justify-between bg-[#0c0d10] border border-[#252936] rounded-xl px-3">
                <StarRating
                  value={draft.rating}
                  onChange={(val) => setDraft({ ...draft, rating: val })}
                  interactive
                  size={18}
                />
                <span className="text-xs font-mono text-zinc-400">{draft.rating}/5</span>
              </div>
            </div>
          </div>

          {/* STAR-TIERED MASTERY TABS (0★ to 5★) */}
          <div className="bg-[#0c0d10] border border-[#252936] rounded-2xl overflow-hidden">
            <div className="flex items-center gap-1 p-2 border-b border-[#252936] overflow-x-auto bg-[#101218]">
              {[0, 1, 2, 3, 4, 5].map((tierNum) => {
                const isActive = activeTier === tierNum;
                const isCurrentMastery = draft.rating === tierNum;
                return (
                  <button
                    key={tierNum}
                    type="button"
                    onClick={() => setActiveTier(tierNum)}
                    className={`shrink-0 flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${
                      isActive
                        ? 'bg-amber-500 text-zinc-950 shadow'
                        : 'bg-[#14161c] text-zinc-300 hover:bg-[#1f232e]'
                    }`}
                  >
                    <span>{tierNum === 0 ? '0★ Overview' : `${tierNum}★`}</span>
                    {isCurrentMastery && (
                      <span
                        className={`w-2 h-2 rounded-full ${isActive ? 'bg-zinc-950' : 'bg-emerald-400'}`}
                        title="Current mastery level"
                      />
                    )}
                  </button>
                );
              })}
            </div>

            <div className="p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex-1 min-w-[200px] flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={currentTier.label}
                    onChange={(e) => updateTier({ label: e.target.value })}
                    className="flex-1 min-w-[180px] bg-[#14161c] border border-[#252936] rounded-lg px-3 py-1.5 text-sm font-semibold text-white focus:border-amber-500 focus:outline-none"
                    placeholder="Tier Goal / Title"
                  />
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs text-zinc-400">Target BPM:</span>
                    <input
                      type="text"
                      value={currentTier.targetBpm}
                      onChange={(e) => updateTier({ targetBpm: e.target.value })}
                      placeholder="e.g. 90"
                      className="w-20 bg-[#14161c] border border-[#252936] rounded-lg px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                </div>
                {draft.rating !== activeTier && (
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, rating: activeTier })}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 text-xs font-semibold transition-colors"
                  >
                    Set Current Mastery to {activeTier}★
                  </button>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-400 mb-1.5">
                  Playing Description / Technique Notes ({activeTier}★ Tier)
                </label>
                <textarea
                  rows={4}
                  value={currentTier.notes}
                  onChange={(e) => updateTier({ notes: e.target.value })}
                  placeholder="Write chord progressions, picking patterns, or fingering tips for this difficulty tier..."
                  className="w-full bg-[#14161c] border border-[#252936] rounded-xl p-3 text-sm text-zinc-100 focus:border-amber-500 focus:outline-none"
                />
              </div>

              {/* External Tab / Lesson Links */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-zinc-400">External Tabs & Sheet Links</label>
                <div className="flex flex-wrap gap-2">
                  {(currentTier.links || []).map((lnk) => (
                    <div
                      key={lnk.id}
                      className="inline-flex items-center gap-2 bg-[#14161c] border border-[#252936] rounded-lg px-3 py-1.5 text-xs"
                    >
                      <a
                        href={lnk.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-amber-400 hover:underline flex items-center gap-1"
                      >
                        <ExternalLink size={12} /> {lnk.label}
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          updateTier({ links: currentTier.links.filter((x) => x.id !== lnk.id) })
                        }
                        className="text-zinc-500 hover:text-red-400"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap sm:flex-nowrap gap-2">
                  <input
                    type="text"
                    value={newLinkLabel}
                    onChange={(e) => setNewLinkLabel(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddLink())}
                    placeholder="Label (e.g. Songsterr Tab)"
                    className="w-full sm:w-44 bg-[#14161c] border border-[#252936] rounded-lg px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                  <input
                    type="url"
                    value={newLinkUrl}
                    onChange={(e) => setNewLinkUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), handleAddLink())}
                    placeholder="https://..."
                    className="flex-1 bg-[#14161c] border border-[#252936] rounded-lg px-2.5 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleAddLink}
                    className="px-3 py-1.5 rounded-lg bg-[#252936] hover:bg-[#323849] text-white text-xs font-semibold shrink-0"
                  >
                    + Add Link
                  </button>
                </div>
              </div>

              {/* PDF Sheet Music Upload / Google Drive Sync & Inline Viewer */}
              <div className="space-y-3 pt-2 border-t border-[#252936]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-medium text-zinc-400 flex items-center gap-1.5">
                    <FileText size={14} className="text-amber-400" />
                    <span>PDF Sheet Music ({activeTier}★)</span>
                    {currentTier.driveFileId && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[10px] text-emerald-300">
                        <Cloud size={10} /> Google Drive
                      </span>
                    )}
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <label
                      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1c202a] hover:bg-[#252936] border border-[#2d3242] text-xs font-medium text-zinc-100 ${
                        pdfBusy ? 'opacity-50 pointer-events-none' : 'cursor-pointer'
                      }`}
                    >
                      {pdfBusy ? (
                        <Loader2 size={13} className="text-amber-400 animate-spin" />
                      ) : (
                        <Upload size={13} className="text-amber-400" />
                      )}
                      {pdfBusy ? 'Syncing...' : 'Upload PDF'}
                      <input
                        type="file"
                        accept="application/pdf"
                        onChange={handlePdfUpload}
                        disabled={pdfBusy}
                        className="hidden"
                      />
                    </label>
                    {(activePdfSrc || currentTier.driveFileId) && (
                      <>
                        {activePdfSrc && (
                          <>
                            {currentTier.driveFileId && (
                            <a
                              href={`https://drive.google.com/file/d/${currentTier.driveFileId}/view`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1c202a] hover:bg-[#252936] text-xs text-zinc-200"
                            >
                              <ExternalLink size={13} /> Drive
                            </a>
                          )}
                          {activePdfSrc && (
                            <a
                              href={activePdfSrc}
                              download={currentTier.pdfName || 'sheet-music.pdf'}
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1c202a] hover:bg-[#252936] text-xs text-zinc-200"
                            >
                              <FileText size={13} /> Download
                            </a>
                          )}
                          </>
                        )}
                        <button
                          type="button"
                          onClick={handleRemovePdf}
                          className="p-1.5 rounded-lg text-zinc-500 hover:text-red-400"
                          title="Remove PDF"
                        >
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {pdfError && (
                  <p className="text-xs text-amber-400 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
                    {pdfError}
                  </p>
                )}

                {!currentTier.pdfBlobId && !currentTier.driveFileId && (
                  <input
                    type="url"
                    value={currentTier.pdfUrl || ''}
                    onChange={(e) => updateTier({ pdfUrl: e.target.value })}
                    placeholder="Or paste a direct PDF URL (https://.../sheet.pdf)"
                    className="w-full bg-[#14161c] border border-[#252936] rounded-lg px-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                )}

                {needsDriveAuth && currentTier.driveFileId && !activePdfSrc && (
                  <div className="rounded-xl border border-[#252936] bg-[#14161c] p-5 flex flex-col items-center justify-center gap-2.5 text-center">
                    <Cloud size={22} className="text-amber-400" />
                    <p className="text-xs text-zinc-300">
                      <span className="font-semibold text-white">{currentTier.pdfName || 'Sheet music PDF'}</span> is
                      stored on your Google Drive.
                    </p>
                    <button
                      type="button"
                      onClick={handleLoadFromDrive}
                      disabled={pdfBusy}
                      className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 text-xs font-bold transition-colors"
                    >
                      {pdfBusy ? 'Loading...' : 'Load PDF from Google Drive'}
                    </button>
                  </div>
                )}

                {pdfBlob ? (
                  <PdfCanvasViewer
                    blob={pdfBlob}
                    expanded={pdfExpanded}
                    onToggleExpand={() => setPdfExpanded((e) => !e)}
                    title={`${draft.title || 'Sheet Music'} (${activeTier}★)`}
                    metronome={metronome}
                  />
                ) : (
                  activePdfSrc && (
                    <div className="rounded-xl overflow-hidden border border-[#252936] bg-zinc-950">
                      <iframe
                        src={activePdfSrc}
                        title="PDF Sheet Music Viewer"
                        className={`w-full ${pdfExpanded ? 'h-[65vh]' : 'h-80'}`}
                      />
                    </div>
                  )
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#252936] bg-[#101218] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={!draft.title.trim() || pdfBusy}
            className="flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-zinc-950 font-bold text-xs transition-colors"
          >
            <Save size={14} />
            Save Song
          </button>
        </div>
      </div>
    </div>
  );
}

function applyPdfCanvasStyle(canvas, { expanded, viewMode, zoom }) {
  if (!expanded || viewMode === 'fit-width') {
    canvas.style.width = '100%';
    canvas.style.height = 'auto';
    canvas.style.maxWidth = 'none';
    canvas.style.maxHeight = 'none';
    return;
  }

  // Režim na výšku (1 strana nebo 2 strany vedle sebe)
  if (zoom <= 100) {
    canvas.style.width = 'auto';
    canvas.style.height = 'auto';
    canvas.style.maxWidth = viewMode === 'two-page' ? '100%' : `${zoom}%`;
    canvas.style.maxHeight =
      zoom === 100 ? 'calc(100vh - 68px)' : `calc((100vh - 68px) * ${zoom / 100})`;
  } else {
    canvas.style.width = 'auto';
    canvas.style.height = `calc((100vh - 68px) * ${zoom / 100})`;
    canvas.style.maxWidth = 'none';
    canvas.style.maxHeight = 'none';
  }
}

function PdfCanvasViewer({ blob, expanded, onToggleExpand, title, metronome }) {
  const viewerRef = useRef(null);
  const scrollRef = useRef(null);
  const containerRef = useRef(null);

  const [rendering, setRendering] = useState(true);
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [renderError, setRenderError] = useState('');
  const [viewMode, setViewMode] = useState('fit-page'); // 'fit-page' | 'two-page' | 'fit-width'
  const [zoom, setZoom] = useState(100);
  const [isNativeFs, setIsNativeFs] = useState(false);

  const styleOptsRef = useRef({ expanded, viewMode, zoom });
  styleOptsRef.current = { expanded, viewMode, zoom };

  // 1) Vykreslení PDF ve vysokém rozlišení (běží jen při změně souboru)
  useEffect(() => {
    let cancelled = false;
    let loadingTask = null;
    let activeRenderTask = null;

    const renderPdf = async () => {
      const container = containerRef.current;
      if (!container || !blob) return;

      setRendering(true);
      setRenderError('');
      setPageCount(0);
      setCurrentPage(1);

      try {
        const buffer = await blob.arrayBuffer();
        if (cancelled) return;

        loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
        const pdfDoc = await loadingTask.promise;
        if (cancelled) return;

        setPageCount(pdfDoc.numPages);
        container.innerHTML = '';

        const dpr = Math.max(window.devicePixelRatio || 1, 2);
        const baseWidth = container.clientWidth || window.innerWidth - 48;
        const targetPixelWidth = Math.min(Math.max(Math.round(baseWidth * dpr), 1800), 2400);

        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
          if (cancelled) return;
          const page = await pdfDoc.getPage(pageNum);
          if (cancelled) return;

          const unscaled = page.getViewport({ scale: 1 });
          const scale = targetPixelWidth / unscaled.width;
          const viewport = page.getViewport({ scale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.dataset.page = String(pageNum);
          canvas.className = 'block rounded-lg shadow-lg bg-white';
          applyPdfCanvasStyle(canvas, styleOptsRef.current);

          const ctx = canvas.getContext('2d');
          container.appendChild(canvas);

          activeRenderTask = page.render({ canvasContext: ctx, viewport });
          await activeRenderTask.promise;
          activeRenderTask = null;
        }
      } catch (err) {
        if (!cancelled && err?.name !== 'RenderingCancelledException') {
          console.error('PDF render error:', err);
          setRenderError('Could not render PDF preview on this device.');
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    };

    renderPdf();

    return () => {
      cancelled = true;
      try {
        activeRenderTask?.cancel();
      } catch {}
      if (loadingTask && typeof loadingTask.destroy === 'function') {
        loadingTask.destroy().catch(() => {});
      }
    };
  }, [blob]);

  // 2) Okamžité přepočítání rozměrů pláten bez překreslování PDF
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.querySelectorAll('canvas').forEach((canvas) => {
      applyPdfCanvasStyle(canvas, { expanded, viewMode, zoom });
    });
  }, [expanded, viewMode, zoom]);

  // Reset zoomu při přepnutí do fullscreenu a zavření nativního FS při odchodu
  useEffect(() => {
    if (expanded) {
      setZoom(100);
    } else if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [expanded]);

  useEffect(() => {
    const onFsChange = () => setIsNativeFs(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const jumpToPage = useCallback(
    (targetPage) => {
      if (!pageCount || !containerRef.current) return;
      const clamped = Math.max(1, Math.min(pageCount, targetPage));
      const canvas = containerRef.current.querySelector(`canvas[data-page="${clamped}"]`);
      if (canvas) {
        canvas.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setCurrentPage(clamped);
      }
    },
    [pageCount]
  );

  // 3) Klávesové zkratky ve fullscreenu (Esc, šipky do stran, PageUp/PageDown)
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (e) => {
      const step = viewMode === 'two-page' ? 2 : 1;
      if (e.key === 'Escape' && !document.fullscreenElement) {
        e.preventDefault();
        onToggleExpand?.();
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        jumpToPage(currentPage + step);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        jumpToPage(currentPage - step);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded, viewMode, currentPage, jumpToPage, onToggleExpand]);

  const handleScroll = () => {
    const scroller = scrollRef.current;
    const container = containerRef.current;
    if (!scroller || !container) return;
    const topEdge = scroller.getBoundingClientRect().top + 32;
    const canvases = container.querySelectorAll('canvas');
    let closestPage = 1;
    let minDist = Infinity;
    canvases.forEach((c) => {
      const dist = Math.abs(c.getBoundingClientRect().top - topEdge);
      if (dist < minDist) {
        minDist = dist;
        closestPage = Number(c.dataset.page) || 1;
      }
    });
    setCurrentPage(closestPage);
  };

  const toggleNativeFullscreen = () => {
    if (!viewerRef.current) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      viewerRef.current.requestFullscreen?.().catch(() => {});
    }
  };

  const pageStep = expanded && viewMode === 'two-page' ? 2 : 1;
  const canNativeFs = typeof document !== 'undefined' && document.fullscreenEnabled;

  const pagesWrapperClass = !expanded
    ? 'flex flex-col items-center gap-3 mx-auto'
    : viewMode === 'two-page'
    ? 'grid grid-cols-1 md:grid-cols-2 gap-3 items-start justify-items-center mx-auto w-fit max-w-full'
    : 'flex flex-col items-center gap-4 mx-auto';

  const pagesWrapperStyle =
    !expanded || viewMode === 'fit-width'
      ? { width: `${zoom}%`, minWidth: zoom > 100 ? `${zoom}%` : undefined }
      : undefined;

  const [bpmInput, setBpmInput] = useState(String(metronome?.bpm ?? 80));

    useEffect(() => {
      if (metronome?.bpm != null) {
        setBpmInput(String(metronome.bpm));
      }
    }, [metronome?.bpm]);

    const commitBpm = () => {
      if (!metronome) return;
      const parsed = Number(bpmInput);
      if (!Number.isNaN(parsed) && parsed >= 40 && parsed <= 240) {
        metronome.setBpm(parsed);
      } else {
        setBpmInput(String(metronome.bpm));
      }
    };

    const cycleMeter = () => {
    if (!metronome?.setTimeSig) return;
    const meters = ['4/4', '3/4', '2/4', '6/8'];
    const idx = meters.indexOf(metronome.timeSig);
    metronome.setTimeSig(meters[(idx + 1) % meters.length]);
  };

  const meterLabel = metronome?.timeSig || '4/4';
      
  return (
    <div
      ref={viewerRef}
      className={
        expanded
          ? 'fixed inset-0 z-[70] bg-[#090a0d] flex flex-col'
          : 'rounded-xl border border-[#252936] bg-zinc-950 overflow-hidden'
      }
    >
      {/* Horní lišta přehrávače not */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#101218] border-b border-[#252936] text-[11px] text-zinc-300">
        <div className="flex items-center gap-2 min-w-0">
          {expanded && title && (
            <span className="font-bold text-white truncate max-w-[180px] sm:max-w-[260px]">{title}</span>
          )}
          {pageCount > 0 && (
            <div className="flex items-center gap-1">
              {pageCount > 1 && (
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage - pageStep)}
                  disabled={currentPage <= 1}
                  className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] disabled:opacity-35 text-zinc-200 font-bold"
                  title="Previous page (←)"
                >
                  ←
                </button>
              )}
              <span className="font-mono text-zinc-400 px-1">
                {currentPage}/{pageCount}
              </span>
              {pageCount > 1 && (
                <button
                  type="button"
                  onClick={() => jumpToPage(currentPage + pageStep)}
                  disabled={currentPage + pageStep > pageCount && currentPage >= pageCount}
                  className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] disabled:opacity-35 text-zinc-200 font-bold"
                  title="Next page (→)"
                >
                  →
                </button>
              )}
            </div>
          )}
        </div>

        {/* Přepínač rozložení ve fullscreenu */}
        {expanded && (
          <div className="flex items-center gap-1 bg-[#0c0d10] p-0.5 rounded-lg border border-[#252936]">
            {[
              { id: 'fit-page', label: 'Celá strana' },
              { id: 'two-page', label: '2 strany' },
              { id: 'fit-width', label: 'Na šířku' },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setViewMode(m.id);
                  setZoom(100);
                }}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                  viewMode === m.id
                    ? 'bg-amber-500 text-zinc-950'
                    : 'text-zinc-400 hover:text-white'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}

        {/* Metronom + Zoom + Fullscreen ovládání */}
        <div className="flex flex-wrap items-center gap-1.5">
          {metronome && (
            <div className="flex items-center gap-1 bg-[#0c0d10] border border-[#252936] rounded-lg px-1.5 py-0.5">
              <button
                type="button"
                onClick={metronome.toggleMetronome}
                className={`flex items-center gap-1 px-2 py-0.5 rounded font-semibold transition-colors ${
                  metronome.isPlaying
                    ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                    : 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
                }`}
                title={metronome.isPlaying ? 'Stop metronome' : 'Start metronome'}
              >
                {metronome.isPlaying ? <Square size={10} className="fill-current" /> : <Play size={10} />}
                <span className="hidden sm:inline">{metronome.isPlaying ? 'Stop' : 'Metronome'}</span>
              </button>

              <button
                type="button"
                onClick={() => metronome.setBpm(metronome.bpm - 5)}
                className="px-1.5 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-200 font-bold"
                title="-5 BPM"
              >
                −
              </button>
              <input
                type="number"
                min={30}
                max={260}
                value={bpmInput}
                onChange={(e) => setBpmInput(e.target.value)}
                onBlur={commitBpm}
                onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget.blur(), commitBpm())}
                className="w-10 bg-transparent text-center font-mono text-white focus:outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                title="BPM (zadej číslo a potvrď Enterem)"
              />
              <button
                type="button"
                onClick={() => metronome.setBpm(metronome.bpm + 5)}
                className="px-1.5 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-200 font-bold"
                title="+5 BPM"
              >
                +
              </button>

              <button
                type="button"
                onClick={cycleMeter}
                className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-amber-300 font-mono font-semibold"
                title="Přepnout takt"
              >
                {meterLabel}
              </button>
            </div>
          )}

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(60, z - 20))}
              className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-200 font-bold"
              title="Zoom out"
            >
              −
            </button>
            <button
              type="button"
              onClick={() => setZoom(100)}
              className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-300 font-mono"
              title="Reset zoom"
            >
              {zoom}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(200, z + 20))}
              className="px-2 py-0.5 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-200 font-bold"
              title="Zoom in"
            >
              +
            </button>
          </div>

          {expanded && canNativeFs && (
            <button
              type="button"
              onClick={toggleNativeFullscreen}
              className="hidden sm:flex items-center gap-1 px-2 py-1 rounded bg-[#1c202a] hover:bg-[#252936] text-zinc-200"
              title="Hide browser bar (F11)"
            >
              {isNativeFs ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              <span>{isNativeFs ? 'Okno' : 'F11'}</span>
            </button>
          )}

          {onToggleExpand && (
            <button
              type="button"
              onClick={onToggleExpand}
              className={`flex items-center gap-1 px-2.5 py-1 rounded font-semibold transition-colors ${
                expanded
                  ? 'bg-red-500/20 hover:bg-red-500/30 text-red-300'
                  : 'bg-amber-500 hover:bg-amber-400 text-zinc-950'
              }`}
              title={expanded ? 'Exit Fullscreen (Esc)' : 'Fullscreen Sheet Music'}
            >
              {expanded ? (
                <>
                  <X size={13} /> Zavřít
                </>
              ) : (
                <>
                  <Maximize2 size={12} /> Fullscreen
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* Plocha se stránkami */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`overflow-auto p-3 ${expanded ? 'flex-1' : 'max-h-[460px]'}`}
      >
        {rendering && (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
            <Loader2 size={14} className="animate-spin text-amber-400" />
            <span>Rendering PDF{pageCount ? ` (${pageCount} pages)` : ''}...</span>
          </div>
        )}
        {renderError && <p className="text-xs text-red-400 text-center py-4">{renderError}</p>}
        <div ref={containerRef} className={pagesWrapperClass} style={pagesWrapperStyle} />
      </div>
    </div>
  );
}

// ============================================================================
// 9. MAIN APPLICATION COMPONENT
// ============================================================================
export default function App() {
  // Firebase Auth & Sync State
  const [user, setUser] = useState(null);
  const [cloudStatus, setCloudStatus] = useState(db ? 'connecting' : 'offline'); // 'connecting' | 'synced' | 'offline'
  const [songs, setSongs] = useState(() => (db ? [] : getStarterSongs()));
  const [sessions, setSessions] = useState([]);
  const [xp, setXp] = useState(0);
  const seededRef = useRef(false);

  // Storage stats modal
  const [showStorageModal, setShowStorageModal] = useState(false);
  const [mediaStats, setMediaStats] = useState({ count: 0, totalBytes: 0, quotaBytes: null });

  const [activeTab, setActiveTab] = useState('calendar'); // 'calendar' | 'songs' | 'kanban' | 'metronome'
  const [toast, setToast] = useState(null);
  const [analyzingLogId, setAnalyzingLogId] = useState(null);

  const showToast = useCallback((msg) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3400);
  }, []);

  useEffect(() => {
    if (!auth) {
      setCloudStatus('offline');
      return;
    }

    const unsub = onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (u) {
        setCloudStatus('connecting');
      } else {
        seededRef.current = false;
        setCloudStatus('signed-out');
        setSongs(getStarterSongs());
        setSessions([]);
        setXp(0);
      }
    });

    return () => unsub();
  }, []);

  const handleGoogleLogin = async () => {
    try {
      await loginWithGoogle();
      showToast('Signed in with Google');
    } catch (err) {
      console.error('Google login error:', err);
      showToast(`Login failed: ${err.code || err.message}`);
    }
  };

  const handleLogout = async () => {
    try {
      await logoutUser();
      showToast('Signed out');
    } catch (err) {
      console.error('Logout error:', err);
    }
  };
  // 2) Firestore Data Listeners (Guarded by user)
  useEffect(() => {
    if (!user || !db) return;

    const songsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'songs');
    const sessionsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'sessions');
    const profileDoc = doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'stats');

    const unsubSongs = onSnapshot(
      songsCol,
      (snap) => {
        setCloudStatus('synced');
        setSongs(snap.docs.map((d) => d.data()));
      },
      (err) => {
        console.error('Songs sync error:', err);
        setCloudStatus('offline');
      }
    );

    const unsubSessions = onSnapshot(
      sessionsCol,
      (snap) => {
        setSessions(snap.docs.map((d) => d.data()));
      },
      (err) => console.error('Sessions sync error:', err)
    );

    const unsubProfile = onSnapshot(
      profileDoc,
      (snap) => {
        if (snap.exists()) {
          setXp(snap.data().xp || 0);
        }
      },
      (err) => console.error('Profile sync error:', err)
    );

    return () => {
      unsubSongs();
      unsubSessions();
      unsubProfile();
    };
  }, [user]);

  // Refresh local IndexedDB storage usage when modal opens
  useEffect(() => {
    if (showStorageModal) {
      getMediaStorageStats().then(setMediaStats);
    }
  }, [showStorageModal]);

  const metronome = useAudioEngine();

  // Group sessions by date key in JS memory
  const logsByDate = useMemo(() => {
    const map = {};
    sessions.forEach((s) => {
      if (!map[s.date]) map[s.date] = [];
      map[s.date].push(s);
    });
    Object.values(map).forEach((arr) => arr.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)));
    return map;
  }, [sessions]);

  // Calendar state
  const todayKey = formatDateKey(new Date());
  const [calMonth, setCalMonth] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedDateKey, setSelectedDateKey] = useState(todayKey);
  const [wizardOpen, setWizardOpen] = useState(false);

  // Song Library & Modal state
  const [editingSong, setEditingSong] = useState(null);
  const [songSearch, setSongSearch] = useState('');
  const [filterStatus, setFilterStatus] = useState('All');
  const [filterGuitar, setFilterGuitar] = useState('All');
  const [filterMinStars, setFilterMinStars] = useState(0);
  const [songSort, setSongSort] = useState('lastPlayed');

  // Kanban drag state
  const [draggedSongId, setDraggedSongId] = useState(null);
  const [dragOverCol, setDragOverCol] = useState(null);

  // Clean-Rep Speed Builder (5-rep streak)
  const [cleanReps, setCleanReps] = useState(0);
  const [bumpAmount, setBumpAmount] = useState(3);
  const [tunerPreset, setTunerPreset] = useState('standard');
  const [tunerLoop, setTunerLoop] = useState(false);

  // ==========================================================================
  // COMPUTED STATS (STREAK, TOTAL TIME, LEVEL & XP)
  // ==========================================================================
  const stats = useMemo(() => {
    const totalMinutesAll = sessions.reduce((sum, l) => sum + (Number(l.totalMinutes) || 0), 0);

    const now = new Date();
    let weekMinutes = 0;
    for (let i = 0; i < 7; i++) {
      const d = new Date(now);
      d.setDate(now.getDate() - i);
      const k = formatDateKey(d);
      (logsByDate[k] || []).forEach((l) => {
        weekMinutes += Number(l.totalMinutes) || 0;
      });
    }

    let streak = 0;
    const checkDate = new Date(now);
    const hasToday = (logsByDate[formatDateKey(checkDate)] || []).length > 0;
    if (!hasToday) {
      checkDate.setDate(checkDate.getDate() - 1);
    }
    while ((logsByDate[formatDateKey(checkDate)] || []).length > 0) {
      streak += 1;
      checkDate.setDate(checkDate.getDate() - 1);
    }

    const level = Math.floor(xp / 250) + 1;
    const xpInLevel = xp % 250;
    const xpProgress = Math.round((xpInLevel / 250) * 100);

    return { totalMinutesAll, weekMinutes, streak, xp, level, xpInLevel, xpProgress };
  }, [sessions, logsByDate, xp]);

  // ==========================================================================
  // FIRESTORE CRUD HANDLERS (WITH IN-MEMORY FALLBACK)
  // ==========================================================================
  const persistSession = async (logEntry) => {
    if (user && db) {
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'sessions', logEntry.id), logEntry);
    } else {
      setSessions((prev) => {
        const exists = prev.some((s) => s.id === logEntry.id);
        return exists ? prev.map((s) => (s.id === logEntry.id ? logEntry : s)) : [...prev, logEntry];
      });
    }
  };

  const persistSong = async (songObj) => {
    if (user && db) {
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'songs', songObj.id), songObj);
    } else {
      setSongs((prev) => {
        const exists = prev.some((s) => s.id === songObj.id);
        return exists ? prev.map((s) => (s.id === songObj.id ? songObj : s)) : [songObj, ...prev];
      });
    }
  };

  const handleSaveGuidedLog = async (logEntry) => {
    await persistSession(logEntry);
    const newXp = xp + (logEntry.xpEarned || 0);
    if (user && db) {
      await setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'stats'), { xp: newXp }, { merge: true });
    } else {
      setXp(newXp);
    }
    // Update Last Played on linked songs
    for (const sid of logEntry.songIds || []) {
      const target = songs.find((s) => s.id === sid);
      if (target) {
        await persistSong({ ...target, lastPlayed: logEntry.date });
      }
    }
    showToast(`Practice logged (+${logEntry.xpEarned} XP)!`);
  };

  const handleUpdateSession = async (logId, updatedLog) => {
    await persistSession(updatedLog);
  };

  const handleDeleteLog = async (log) => {
    if (log.media?.length) {
      for (const m of log.media) {
        if (item.driveFileId) deleteFileFromDrive(item.driveFileId, getStoredDriveToken())
        await deleteBlob(m.blobId);
      }
    }
    if (user && db) {
      await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'sessions', log.id));
    } else {
      setSessions((prev) => prev.filter((s) => s.id !== log.id));
    }
    showToast('Practice log deleted.');
  };

  const handleRunAICoachOnLog = async (log) => {
    setAnalyzingLogId(log.id);
    try {
      const songTitles = (log.songIds || [])
        .map((sid) => songs.find((s) => s.id === sid)?.title)
        .filter(Boolean);
      const feedback = await requestAICoachFeedback({ logEntry: log, songTitles });
      await persistSession({ ...log, aiFeedback: feedback });
      showToast('AI Coach feedback updated!');
    } catch (err) {
      showToast(err.message || 'AI Coach request failed.');
    } finally {
      setAnalyzingLogId(null);
    }
  };

const handleSaveSong = async (savedSong) => {
    setSongs((prev) => {
      const exists = prev.some((s) => s.id === savedSong.id);
      return exists
        ? prev.map((s) => (s.id === savedSong.id ? savedSong : s))
        : [savedSong, ...prev];
    });
    setEditingSong(null);

    try {
      await persistSong(savedSong);
      showToast(`Saved "${savedSong.title}".`);
    } catch (err) {
      console.error('Save song error:', err);
      showToast(`Save failed: ${err.code || err.message}`);
    }
  };

  const handleDeleteSong = async (songId) => {
    setSongs((prev) => prev.filter((s) => s.id !== songId));
    setEditingSong(null);

    try {
      if (user && db) {
        await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'songs', songId));
      }
      showToast('Song removed from library.');
    } catch (err) {
      console.error('Delete song error:', err);
      showToast(`Delete failed: ${err.code || err.message}`);
    }
  };

  const handleQuickSongPatch = async (songId, patch) => {
    const target = songs.find((s) => s.id === songId);
    if (!target) return;
    const updated = { ...target, ...patch };
    setSongs((prev) => prev.map((s) => (s.id === songId ? updated : s)));

    try {
      await persistSong(updated);
    } catch (err) {
      console.error('Quick patch error:', err);
      showToast(`Update failed: ${err.code || err.message}`);
    }
  };

  // Filtered & sorted songs
  const filteredSongs = useMemo(() => {
    return songs
      .filter((s) => {
        if (filterStatus !== 'All' && s.status !== filterStatus) return false;
        if (filterGuitar !== 'All' && s.guitarType !== filterGuitar && s.guitarType !== 'Both') return false;
        if (s.rating < filterMinStars) return false;
        if (songSearch.trim()) {
          const q = songSearch.toLowerCase();
          const inTitle = s.title.toLowerCase().includes(q);
          const inArtist = (s.artist || '').toLowerCase().includes(q);
          const inTags = (s.tags || []).some((t) => t.toLowerCase().includes(q));
          if (!inTitle && !inArtist && !inTags) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (songSort === 'rating') return b.rating - a.rating;
        if (songSort === 'title') return a.title.localeCompare(b.title);
        const da = a.lastPlayed || '0000-00-00';
        const dbDate = b.lastPlayed || '0000-00-00';
        return dbDate.localeCompare(da);
      });
  }, [songs, filterStatus, filterGuitar, filterMinStars, songSearch, songSort]);

  // Calendar grid generation
  const calendarDays = useMemo(() => {
    const year = calMonth.getFullYear();
    const month = calMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startOffset = (firstDay.getDay() + 6) % 7;
    const cells = [];
    for (let i = 0; i < startOffset; i++) cells.push(null);
    for (let d = 1; d <= lastDay.getDate(); d++) {
      cells.push(new Date(year, month, d));
    }
    return cells;
  }, [calMonth]);

  const selectedDayLogs = logsByDate[selectedDateKey] || [];

  // ==========================================================================
  // RENDER
  // ==========================================================================
  return (
    <div className="min-h-screen bg-[#0c0d10] text-zinc-100 font-sans selection:bg-amber-500/30 selection:text-amber-200 flex flex-col">
      {/* TOP NAVIGATION & PERSISTENT MINI-METRONOME DOCK */}
      <header className="sticky top-0 z-30 bg-[#101218]/90 backdrop-blur-md border-b border-[#252936]">
        <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between gap-3">
          {/* Brand */}
          <div className="flex items-center gap-2.5 shrink-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center shadow-lg shadow-amber-500/20">
              <Music size={19} className="text-zinc-950" />
            </div>
            <div className="hidden sm:block">
              <div className="text-sm font-bold tracking-tight text-white leading-none">FretFlow</div>
              <div className="text-[10px] font-medium uppercase tracking-widest text-amber-400/90 mt-0.5">
                Guitar Practice Studio
              </div>
            </div>
          </div>

          {/* Main Navigation Tabs */}
          <nav className="flex items-center gap-1 bg-[#0c0d10] p-1 rounded-xl border border-[#252936] overflow-x-auto">
            {[
              { id: 'calendar', label: 'Practice Calendar', icon: CalendarIcon },
              { id: 'songs', label: 'Song Library', icon: Music },
              { id: 'kanban', label: 'Kanban Board', icon: Kanban },
              { id: 'metronome', label: 'Metronome & Tuner', icon: Activity },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all whitespace-nowrap ${
                    active
                      ? 'bg-[#1c202a] text-amber-400 shadow-sm border border-[#2d3242]'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  <Icon size={14} />
                  <span className="hidden md:inline">{tab.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right: Persistent Mini-Metronome Pill + Cloud/Storage Status */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="flex items-center gap-2 bg-[#0c0d10] border border-[#252936] rounded-full px-2.5 py-1">
              <span
                className={`w-2 h-2 rounded-full transition-transform ${
                  metronome.isPlaying
                    ? metronome.currentBeat === 0
                      ? 'bg-amber-400 scale-125 shadow shadow-amber-400'
                      : 'bg-emerald-400'
                    : 'bg-zinc-600'
                }`}
              />
              <button
                type="button"
                onClick={() => setActiveTab('metronome')}
                className="font-mono text-xs font-bold text-zinc-200 hover:text-amber-400 transition-colors"
                title="Open Metronome"
              >
                {metronome.bpm} <span className="text-[10px] text-zinc-500">BPM</span>
              </button>
              <button
                type="button"
                onClick={metronome.toggleMetronome}
                className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors ${
                  metronome.isPlaying
                    ? 'bg-red-500/20 text-red-400 hover:bg-red-500/30'
                    : 'bg-amber-500 text-zinc-950 hover:bg-amber-400'
                }`}
                title={metronome.isPlaying ? 'Stop Metronome' : 'Start Metronome'}
              >
                {metronome.isPlaying ? (
                  <Square size={10} className="fill-current" />
                ) : (
                  <Play size={10} className="fill-current ml-0.5" />
                )}
              </button>
            </div>

            {auth && !user ? (
              <button
                type="button"
                onClick={handleGoogleLogin}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 text-xs font-bold transition-colors"
                title="Sign in with Google to sync across devices"
              >
                Sign in with Google
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => setShowStorageModal(true)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#0c0d10] border border-[#252936] text-xs font-medium text-zinc-300 hover:border-zinc-500 transition-colors"
                  title={user?.email ? `Signed in as ${user.email}` : 'Cloud Sync & Local Media Storage'}
                >
                  <Cloud
                    size={14}
                    className={
                      cloudStatus === 'synced'
                        ? 'text-emerald-400'
                        : cloudStatus === 'connecting'
                        ? 'text-amber-400 animate-pulse'
                        : 'text-zinc-500'
                    }
                  />
                  <span className="hidden lg:inline">
                    {cloudStatus === 'synced'
                      ? user?.displayName?.split(' ')[0] || 'Synced'
                      : cloudStatus === 'connecting'
                      ? 'Syncing'
                      : 'Local'}
                  </span>
                </button>
                {user && (
                  <button
                    type="button"
                    onClick={handleLogout}
                    className="px-2.5 py-1.5 rounded-xl bg-[#0c0d10] border border-[#252936] text-xs text-zinc-400 hover:text-red-400 hover:border-red-500/40 transition-colors"
                    title={`Sign out (${user.email})`}
                  >
                    Sign out
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {/* MAIN CONTENT AREA */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 py-6">
        {/* ================================================================ */}
        {/* VIEW 1: PRACTICE CALENDAR & DAY DETAILS                          */}
        {/* ================================================================ */}
        {activeTab === 'calendar' && (
          <div className="space-y-6">
            {/* Top Gamified Stats Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-4 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-orange-500/15 border border-orange-500/30 flex items-center justify-center text-orange-400">
                  <Flame size={22} />
                </div>
                <div>
                  <div className="text-xs font-medium text-zinc-400">Current Streak</div>
                  <div className="text-2xl font-bold text-white">
                    {stats.streak} <span className="text-sm font-normal text-zinc-400">days</span>
                  </div>
                </div>
              </div>

              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-4 flex items-center gap-4">
                <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                  <Clock size={22} />
                </div>
                <div>
                  <div className="text-xs font-medium text-zinc-400">Practice Time</div>
                  <div className="text-2xl font-bold text-white">
                    {stats.weekMinutes}m{' '}
                    <span className="text-xs font-normal text-zinc-400">
                      this week • {(stats.totalMinutesAll / 60).toFixed(1)}h total
                    </span>
                  </div>
                </div>
              </div>

              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-4 flex flex-col justify-center gap-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Award size={18} className="text-amber-400" />
                    <span className="text-sm font-bold text-white">Level {stats.level} Guitarist</span>
                  </div>
                  <span className="text-xs font-mono text-amber-400">{stats.xpInLevel} / 250 XP</span>
                </div>
                <div className="w-full h-2 rounded-full bg-[#0c0d10] overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-orange-500 rounded-full transition-all duration-500"
                    style={{ width: `${stats.xpProgress}%` }}
                  />
                </div>
              </div>
            </div>

            {/* Calendar + Day Details Split Layout */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Monthly Calendar Grid */}
              <div className="lg:col-span-7 bg-[#14161c] border border-[#252936] rounded-2xl p-5">
                <div className="flex items-center justify-between mb-5">
                  <h2 className="text-lg font-bold text-white">
                    {calMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
                  </h2>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const now = new Date();
                        setCalMonth(new Date(now.getFullYear(), now.getMonth(), 1));
                        setSelectedDateKey(todayKey);
                      }}
                      className="px-3 py-1.5 rounded-lg bg-[#0c0d10] border border-[#252936] text-xs font-medium text-zinc-300 hover:text-white"
                    >
                      Today
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() - 1, 1))}
                      className="p-1.5 rounded-lg bg-[#0c0d10] border border-[#252936] text-zinc-300 hover:text-white"
                    >
                      <ChevronLeft size={16} />
                    </button>
                    <button
                      type="button"
                      onClick={() => setCalMonth(new Date(calMonth.getFullYear(), calMonth.getMonth() + 1, 1))}
                      className="p-1.5 rounded-lg bg-[#0c0d10] border border-[#252936] text-zinc-300 hover:text-white"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-7 gap-2 mb-2 text-center">
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
                    <div key={d} className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                      {d}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-2">
                  {calendarDays.map((dateObj, idx) => {
                    if (!dateObj) return <div key={`empty-${idx}`} className="h-16 sm:h-20" />;
                    const key = formatDateKey(dateObj);
                    const logs = logsByDate[key] || [];
                    const practiced = logs.length > 0;
                    const mins = logs.reduce((s, l) => s + (Number(l.totalMinutes) || 0), 0);
                    const hasMedia = logs.some((l) => l.media && l.media.length > 0);
                    const hasAI = logs.some((l) => l.aiFeedback);
                    const isSelected = key === selectedDateKey;
                    const isToday = key === todayKey;

                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setSelectedDateKey(key)}
                        className={`h-16 sm:h-20 rounded-xl p-2 flex flex-col justify-between text-left border transition-all ${
                          isSelected
                            ? 'bg-amber-500/15 border-amber-500 ring-1 ring-amber-500/40'
                            : practiced
                            ? 'bg-emerald-500/10 border-emerald-500/30 hover:border-emerald-400/60'
                            : 'bg-[#0c0d10] border-[#252936] hover:border-zinc-600'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span
                            className={`text-xs font-semibold ${
                              isToday
                                ? 'bg-amber-500 text-zinc-950 px-1.5 py-0.5 rounded-md'
                                : isSelected
                                ? 'text-amber-300'
                                : 'text-zinc-300'
                            }`}
                          >
                            {dateObj.getDate()}
                          </span>
                          <div className="flex items-center gap-1">
                            {hasAI && <Brain size={11} className="text-amber-400" />}
                            {hasMedia && <Mic size={11} className="text-emerald-400" />}
                          </div>
                        </div>

                        {practiced ? (
                          <div className="space-y-1 w-full">
                            <div className="text-[11px] font-bold text-emerald-400 leading-none">{mins}m</div>
                            <div className="w-full h-1 rounded-full bg-emerald-500/60" />
                          </div>
                        ) : (
                          <div className="w-1.5 h-1.5 rounded-full bg-zinc-800" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Day Detail Panel */}
              <div className="lg:col-span-5 bg-[#14161c] border border-[#252936] rounded-2xl p-5 flex flex-col">
                <div className="flex items-center justify-between pb-4 border-b border-[#252936]">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Selected Day</div>
                    <h3 className="text-lg font-bold text-white">
                      {new Date(selectedDateKey + 'T12:00:00').toLocaleDateString('en-US', {
                        weekday: 'long',
                        month: 'short',
                        day: 'numeric',
                      })}
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => setWizardOpen(true)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition-colors"
                  >
                    <Sparkles size={14} />
                    Start Session
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto pt-4 space-y-4">
                  {selectedDayLogs.length === 0 && (
                    <div className="py-12 text-center space-y-4">
                      <div className="w-12 h-12 mx-auto rounded-2xl bg-[#0c0d10] border border-[#252936] flex items-center justify-center text-zinc-500">
                        <CalendarIcon size={22} />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-zinc-200">No practice logged yet</p>
                        <p className="text-xs text-zinc-400 mt-1">
                          Launch the Guided Practice Session for {selectedDateKey} to track phases, record clips, and get AI Coach feedback.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setWizardOpen(true)}
                        className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs"
                      >
                        Start Guided Session
                      </button>
                    </div>
                  )}

                  {/* Existing Logs for Selected Day */}
                  {selectedDayLogs.map((log) => (
                    <div
                      key={log.id}
                      className="bg-[#0c0d10] border border-[#252936] rounded-xl p-4 space-y-3.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-bold text-white">{log.templateName}</span>
                          <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 text-[11px] font-semibold">
                            {log.totalMinutes} min
                          </span>
                          <span className="px-2 py-0.5 rounded-md bg-[#1c202a] text-zinc-300 text-[11px]">
                            {log.guitarFocus}
                          </span>
                          {log.peakBpm > 0 && (
                            <span className="px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 text-[11px] font-mono">
                              {log.peakBpm} BPM
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteLog(log)}
                          className="text-zinc-500 hover:text-red-400 p-1"
                          title="Delete log"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      {/* Phases List */}
                      {log.phases?.length > 0 && (
                        <div className="space-y-1">
                          {log.phases.map((p, idx) => (
                            <div key={idx} className="flex items-center justify-between text-xs py-0.5">
                              <span className="flex items-center gap-1.5 text-zinc-300">
                                <CheckCircle2
                                  size={13}
                                  className={p.completed ? 'text-emerald-400' : 'text-zinc-600'}
                                />
                                {p.name}
                              </span>
                              <span className="text-zinc-500 font-mono">{p.minutes}m</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Linked Songs */}
                      {log.songIds?.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {log.songIds.map((sid) => {
                            const s = songs.find((x) => x.id === sid);
                            if (!s) return null;
                            return (
                              <button
                                key={sid}
                                type="button"
                                onClick={() => setEditingSong({ song: s, isNew: false })}
                                className="px-2 py-1 rounded-md bg-[#14161c] border border-[#252936] hover:border-amber-500/50 text-[11px] text-amber-300 flex items-center gap-1"
                              >
                                <Music size={10} /> {s.title}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Journal Notes */}
                      {(log.journal?.notes || log.journal?.problemSpots || log.journal?.nextPlan) && (
                        <div className="space-y-1 pt-2 border-t border-[#1e222e] text-xs">
                          {log.journal?.notes && <p className="text-zinc-300">{log.journal.notes}</p>}
                          {log.journal?.problemSpots && (
                            <div className="text-amber-300/90">
                              <span className="font-semibold">Issues:</span> {log.journal.problemSpots}
                            </div>
                          )}
                          {log.journal?.nextPlan && (
                            <div className="text-emerald-300/90">
                              <span className="font-semibold">Next plan:</span> {log.journal.nextPlan}
                            </div>
                          )}
                        </div>
                      )}

                      {/* AI Coach Feedback Section */}
                      <div className="pt-2 border-t border-[#1e222e]">
                        {log.aiFeedback || analyzingLogId === log.id ? (
                          <AICoachReportCard
                            feedback={log.aiFeedback}
                            isLoading={analyzingLogId === log.id}
                            onRerun={() => handleRunAICoachOnLog(log)}
                          />
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleRunAICoachOnLog(log)}
                            className="w-full py-2 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 text-amber-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Brain size={14} /> Get AI Coach Feedback
                          </button>
                        )}
                      </div>

                      {/* Attached Media + Add New Recording */}
                      <div className="space-y-2 pt-2 border-t border-[#1e222e]">
                        <div className="text-[11px] font-semibold uppercase text-zinc-500">
                          Audio / Video Recordings
                        </div>
                        {(log.media || []).map((m) => (
                          <MediaAttachmentPlayer
                            key={m.id}
                            item={m}
                            onDelete={async (item) => {
                              await deleteBlob(item.blobId);
                              if (item.driveFileId) deleteFileFromDrive(item.driveFileId, getStoredDriveToken())
                              await persistSession({
                                ...log,
                                media: (log.media || []).filter((x) => x.id !== item.id),
                              });
                            }}
                          />
                        ))}
                        <MediaRecorderWidget
                          onAddMedia={async (newMedia) => {
                            await persistSession({
                              ...log,
                              media: [...(log.media || []), newMedia],
                            });
                            showToast('Recording attached!');
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* VIEW 2: SONG LIBRARY                                             */}
        {/* ================================================================ */}
        {activeTab === 'songs' && (
          <div className="space-y-5">
            <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={songSearch}
                    onChange={(e) => setSongSearch(e.target.value)}
                    placeholder="Search songs, artists, or tags..."
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl pl-9 pr-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={songSort}
                    onChange={(e) => setSongSort(e.target.value)}
                    className="bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-xs text-zinc-200 focus:border-amber-500 focus:outline-none"
                  >
                    <option value="lastPlayed">Sort: Last Played</option>
                    <option value="rating">Sort: Mastery</option>
                    <option value="title">Sort: Title A–Z</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setEditingSong({ song: null, isNew: true })}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs transition-colors"
                  >
                    <Plus size={15} /> Add Song
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <div className="flex items-center gap-1.5">
                  <span className="text-zinc-500">Status:</span>
                  {['All', 'Planned', 'Learning', 'Learned'].map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setFilterStatus(st)}
                      className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                        filterStatus === st
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-[#0c0d10] text-zinc-400 border border-[#252936] hover:text-zinc-200'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-zinc-500">Instrument:</span>
                  {['All', 'Acoustic', 'Electric'].map((gt) => (
                    <button
                      key={gt}
                      type="button"
                      onClick={() => setFilterGuitar(gt)}
                      className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                        filterGuitar === gt
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          : 'bg-[#0c0d10] text-zinc-400 border border-[#252936] hover:text-zinc-200'
                      }`}
                    >
                      {gt}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <span className="text-zinc-500">Min Mastery:</span>
                  <select
                    value={filterMinStars}
                    onChange={(e) => setFilterMinStars(Number(e.target.value))}
                    className="bg-[#0c0d10] border border-[#252936] rounded-lg px-2 py-1 text-xs text-zinc-200"
                  >
                    <option value={0}>Any (0+★)</option>
                    <option value={1}>1+★</option>
                    <option value={2}>2+★</option>
                    <option value={3}>3+★</option>
                    <option value={4}>4+★</option>
                    <option value={5}>5★ Only</option>
                  </select>
                </div>
              </div>
            </div>

            {filteredSongs.length === 0 ? (
              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-12 text-center text-zinc-400 text-sm">
                No songs match your current filters.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredSongs.map((song) => (
                  <div
                    key={song.id}
                    onClick={() => setEditingSong({ song, isNew: false })}
                    className="bg-[#14161c] border border-[#252936] hover:border-amber-500/50 rounded-2xl p-4 flex flex-col justify-between gap-4 cursor-pointer transition-all group"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-base font-bold text-white group-hover:text-amber-300 transition-colors truncate">
                            {song.title}
                          </h3>
                          <p className="text-xs text-zinc-400 truncate">{song.artist || 'Unknown Artist'}</p>
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider ${
                            song.status === 'Learned'
                              ? 'bg-emerald-500/15 text-emerald-400'
                              : song.status === 'Learning'
                              ? 'bg-amber-500/15 text-amber-300'
                              : 'bg-zinc-800 text-zinc-400'
                          }`}
                        >
                          {song.status}
                        </span>
                      </div>

                      <div className="flex items-center justify-between">
                        <StarRating
                          value={song.rating}
                          interactive
                          size={16}
                          onChange={(val) => handleQuickSongPatch(song.id, { rating: val })}
                        />
                        <span className="text-[11px] px-2 py-0.5 rounded bg-[#0c0d10] border border-[#252936] text-zinc-300">
                          {song.guitarType} • {song.tuning}
                        </span>
                      </div>

                      {song.tiers?.[song.rating]?.label && (
                        <p className="text-xs font-bold text-zinc-400 line-clamp-2">
                          {song.tiers[song.rating].label}
                        </p>
                      )}

                      {song.tiers?.[song.rating]?.notes && (
                        <p className="text-xs text-zinc-400 line-clamp-2">{song.tiers[song.rating].notes}</p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-3 border-t border-[#252936] text-xs">
                      <span className="text-zinc-500 shrink-0">
                        Last played: <span className="text-zinc-300">{formatRelativeDate(song.lastPlayed)}</span>
                      </span>

                      <div className="flex-1 flex flex-wrap items-center justify-center gap-1 min-w-0">
                        {(song.tags || []).map((tag) => (
                          <span
                            key={tag}
                            className="px-1.5 py-0.5 rounded bg-[#0c0d10] border border-[#252936] text-zinc-400 text-[10px]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleQuickSongPatch(song.id, { lastPlayed: todayKey });
                          showToast(`Logged play for "${song.title}" today!`);
                        }}
                        className="shrink-0 px-2.5 py-1 rounded-lg bg-[#0c0d10] hover:bg-emerald-500/20 hover:text-emerald-300 border border-[#252936] text-zinc-300 text-[11px] font-medium transition-colors"
                      >
                        Log Play Today
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ================================================================ */}
        {/* VIEW 3: KANBAN BOARD                                             */}
        {/* ================================================================ */}
        {activeTab === 'kanban' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 bg-[#14161c] border border-[#252936] rounded-2xl p-4">
              <div className="flex flex-wrap items-center gap-2 flex-1">
                <div className="relative min-w-[200px] flex-1 max-w-xs">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={songSearch}
                    onChange={(e) => setSongSearch(e.target.value)}
                    placeholder="Filter board..."
                    className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl pl-8 pr-3 py-1.5 text-xs text-white focus:border-amber-500 focus:outline-none"
                  />
                </div>
                <select
                  value={filterGuitar}
                  onChange={(e) => setFilterGuitar(e.target.value)}
                  className="bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-1.5 text-xs text-zinc-200"
                >
                  <option value="All">All Instruments</option>
                  <option value="Acoustic">Acoustic</option>
                  <option value="Electric">Electric</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => setEditingSong({ song: null, isNew: true })}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-zinc-950 font-bold text-xs"
              >
                <Plus size={14} /> Add Song
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
              {['Planned', 'Learning', 'Learned'].map((colStatus, colIdx) => {
                const colSongs = filteredSongs.filter((s) => s.status === colStatus);
                const isDropTarget = dragOverCol === colStatus;
                const statuses = ['Planned', 'Learning', 'Learned'];

                return (
                  <div
                    key={colStatus}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverCol(colStatus);
                    }}
                    onDragLeave={() => setDragOverCol(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverCol(null);
                      const sid = e.dataTransfer.getData('text/plain') || draggedSongId;
                      if (sid) {
                        handleQuickSongPatch(sid, { status: colStatus });
                        setDraggedSongId(null);
                      }
                    }}
                    className={`bg-[#14161c] border rounded-2xl p-4 min-h-[420px] flex flex-col transition-all ${
                      isDropTarget
                        ? 'border-amber-500 bg-amber-500/5 ring-2 ring-amber-500/30'
                        : 'border-[#252936]'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-4 pb-3 border-b border-[#252936]">
                      <div className="flex items-center gap-2">
                        <span
                          className={`w-2.5 h-2.5 rounded-full ${
                            colStatus === 'Learned'
                              ? 'bg-emerald-400'
                              : colStatus === 'Learning'
                              ? 'bg-amber-400'
                              : 'bg-zinc-500'
                          }`}
                        />
                        <h3 className="text-sm font-bold text-white">{colStatus}</h3>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-[#0c0d10] border border-[#252936] text-xs font-mono text-zinc-400">
                        {colSongs.length}
                      </span>
                    </div>

                    <div className="space-y-3 flex-1">
                      {colSongs.map((song) => (
                        <div
                          key={song.id}
                          draggable
                          onDragStart={(e) => {
                            setDraggedSongId(song.id);
                            e.dataTransfer.setData('text/plain', song.id);
                          }}
                          onDragEnd={() => {
                            setDraggedSongId(null);
                            setDragOverCol(null);
                          }}
                          onClick={() => setEditingSong({ song, isNew: false })}
                          className="bg-[#0c0d10] border border-[#252936] hover:border-amber-500/50 rounded-xl p-3.5 cursor-grab active:cursor-grabbing space-y-2.5 transition-all"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="text-sm font-bold text-white truncate">{song.title}</div>
                              <div className="text-xs text-zinc-400 truncate">{song.artist}</div>
                            </div>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#14161c] border border-[#252936] text-zinc-300 shrink-0">
                              {song.guitarType}
                            </span>
                          </div>

                          <div className="flex items-center justify-between">
                            <StarRating
                              value={song.rating}
                              interactive
                              size={14}
                              onChange={(val) => handleQuickSongPatch(song.id, { rating: val })}
                            />
                            <span className="text-[11px] text-zinc-500">{song.tuning}</span>
                          </div>

                          <div className="flex items-center justify-between pt-2 border-t border-[#1e222e]">
                            <span className="text-[11px] text-zinc-500">
                              {formatRelativeDate(song.lastPlayed)}
                            </span>
                            <div className="flex items-center gap-1">
                              {colIdx > 0 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleQuickSongPatch(song.id, { status: statuses[colIdx - 1] });
                                  }}
                                  className="p-1 rounded bg-[#14161c] hover:bg-[#252936] text-zinc-400 hover:text-white"
                                  title={`Move to ${statuses[colIdx - 1]}`}
                                >
                                  <ArrowLeft size={12} />
                                </button>
                              )}
                              {colIdx < 2 && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleQuickSongPatch(song.id, { status: statuses[colIdx + 1] });
                                  }}
                                  className="p-1 rounded bg-[#14161c] hover:bg-[#252936] text-zinc-400 hover:text-white"
                                  title={`Move to ${statuses[colIdx + 1]}`}
                                >
                                  <ArrowRight size={12} />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                      {colSongs.length === 0 && (
                        <div className="h-24 border border-dashed border-[#252936] rounded-xl flex items-center justify-center text-xs text-zinc-600">
                          Drop songs here
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* VIEW 4: METRONOME & REFERENCE TUNER                              */}
        {/* ================================================================ */}
        {activeTab === 'metronome' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Main Metronome Console */}
            <div className="lg:col-span-7 bg-[#14161c] border border-[#252936] rounded-2xl p-6 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-lg font-bold text-white flex items-center gap-2">
                    <Activity size={18} className="text-amber-400" /> Studio Metronome
                  </h2>
                  <p className="text-xs text-zinc-400">Web Audio API lookahead scheduler</p>
                </div>
                <div className="text-right">
                  <div className="text-[11px] uppercase tracking-wider text-zinc-400">Notes Per Second</div>
                  <div className="font-mono text-lg font-bold text-emerald-400">{metronome.nps} NPS</div>
                </div>
              </div>

              {/* Visual Beat Indicators */}
              <div className="flex items-center justify-center gap-3 py-2">
                {Array.from({ length: metronome.beatsPerBar }).map((_, i) => {
                  const isActive = metronome.isPlaying && metronome.currentBeat === i;
                  const isAccent = i === 0 && metronome.accentFirst;
                  return (
                    <div
                      key={i}
                      className={`w-5 h-5 sm:w-6 sm:h-6 rounded-full border transition-all duration-75 ${
                        isActive
                          ? isAccent
                            ? 'bg-amber-400 border-amber-300 scale-125 shadow-lg shadow-amber-500/50'
                            : 'bg-emerald-400 border-emerald-300 scale-110 shadow-lg shadow-emerald-500/40'
                          : 'bg-[#0c0d10] border-[#2d3242]'
                      }`}
                    />
                  );
                })}
              </div>

              {/* BPM Display & Controls */}
              <div className="text-center space-y-4">
                <div className="font-mono text-7xl font-black tracking-tight text-white">
                  {metronome.bpm}
                  <span className="text-lg font-medium text-zinc-500 ml-2">BPM</span>
                </div>

                <input
                  type="range"
                  min={40}
                  max={240}
                  value={metronome.bpm}
                  onChange={(e) => metronome.setBpm(e.target.value)}
                  className="w-full accent-amber-500 cursor-pointer"
                />

                <div className="flex flex-wrap items-center justify-center gap-2">
                  {[-5, -1, 1, 5].map((delta) => (
                    <button
                      key={delta}
                      type="button"
                      onClick={() => metronome.setBpm(metronome.bpm + delta)}
                      className="px-3.5 py-2 rounded-xl bg-[#0c0d10] border border-[#252936] hover:border-zinc-500 text-xs font-mono font-bold text-zinc-200"
                    >
                      {delta > 0 ? `+${delta}` : delta}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={metronome.handleTapTempo}
                    className="px-4 py-2 rounded-xl bg-[#1c202a] hover:bg-[#252936] border border-[#2d3242] text-xs font-semibold text-amber-300"
                  >
                    Tap Tempo
                  </button>
                </div>

                <button
                  type="button"
                  onClick={metronome.toggleMetronome}
                  className={`w-full sm:w-56 py-3.5 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 mx-auto transition-all ${
                    metronome.isPlaying
                      ? 'bg-red-500 hover:bg-red-600 text-white shadow-lg shadow-red-500/20'
                      : 'bg-amber-500 hover:bg-amber-400 text-zinc-950 shadow-lg shadow-amber-500/20'
                  }`}
                >
                  {metronome.isPlaying ? (
                    <Square size={16} className="fill-current" />
                  ) : (
                    <Play size={16} className="fill-current" />
                  )}
                  {metronome.isPlaying ? 'Stop Metronome' : 'Start Metronome'}
                </button>
              </div>

              {/* Time Sig, Subdivision, Sound & Volume */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[#252936]">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1.5">
                    Time Signature
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {['2/4', '3/4', '4/4', '6/8'].map((sig) => (
                      <button
                        key={sig}
                        type="button"
                        onClick={() => metronome.setTimeSig(sig)}
                        className={`py-1.5 rounded-lg text-xs font-mono font-semibold border ${
                          metronome.timeSig === sig
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-[#0c0d10] border-[#252936] text-zinc-400'
                        }`}
                      >
                        {sig}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold uppercase text-zinc-400 mb-1.5">
                    Subdivision
                  </label>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { val: 1, label: 'Quarter (1x)' },
                      { val: 2, label: 'Eighth (2x)' },
                      { val: 3, label: 'Triplet (3x)' },
                      { val: 4, label: 'Sixteenth (4x)' },
                    ].map((sub) => (
                      <button
                        key={sub.val}
                        type="button"
                        onClick={() => metronome.setSubdivision(sub.val)}
                        className={`py-1.5 rounded-lg text-xs font-medium border ${
                          metronome.subdivision === sub.val
                            ? 'bg-amber-500/20 border-amber-500 text-amber-300'
                            : 'bg-[#0c0d10] border-[#252936] text-zinc-400'
                        }`}
                      >
                        {sub.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2">
                  <span className="text-xs text-zinc-300">Sound Preset</span>
                  <select
                    value={metronome.soundPreset}
                    onChange={(e) => metronome.setSoundPreset(e.target.value)}
                    className="bg-transparent text-xs font-semibold text-amber-400 focus:outline-none"
                  >
                    <option value="click" className="bg-[#14161c]">Classic Click</option>
                    <option value="woodblock" className="bg-[#14161c]">Woodblock</option>
                    <option value="beep" className="bg-[#14161c]">Digital Beep</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2">
                  <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={metronome.accentFirst}
                      onChange={(e) => metronome.setAccentFirst(e.target.checked)}
                      className="accent-amber-500"
                    />
                    Accent Beat 1
                  </label>
                  <div className="flex items-center gap-1.5">
                    <Volume2 size={14} className="text-zinc-400" />
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={metronome.volume}
                      onChange={(e) => metronome.setVolume(Number(e.target.value))}
                      className="w-20 accent-amber-500"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Right Column: Clean-Rep Speed Builder & Reference Pitch Tuner */}
            <div className="lg:col-span-5 space-y-6">
              {/* Clean-Rep Speed Builder */}
              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Gauge size={16} className="text-emerald-400" /> Clean-Rep Speed Builder
                  </h3>
                  <select
                    value={bumpAmount}
                    onChange={(e) => setBumpAmount(Number(e.target.value))}
                    className="bg-[#0c0d10] border border-[#252936] rounded-lg px-2 py-1 text-xs text-zinc-300"
                  >
                    <option value={2}>Auto-bump +2 BPM</option>
                    <option value={3}>Auto-bump +3 BPM</option>
                    <option value={5}>Auto-bump +5 BPM</option>
                  </select>
                </div>

                <p className="text-xs text-zinc-400">
                  Play 5 clean repetitions in a row to automatically bump the metronome tempo. Hit Mistake to reset your streak.
                </p>

                <div className="flex items-center justify-between bg-[#0c0d10] border border-[#252936] rounded-xl p-3.5">
                  <div className="flex items-center gap-2">
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        className={`w-5 h-5 rounded-full transition-all ${
                          i < cleanReps
                            ? 'bg-emerald-400 shadow shadow-emerald-400/50 scale-105'
                            : 'bg-zinc-800 border border-zinc-700'
                        }`}
                      />
                    ))}
                  </div>
                  <span className="font-mono text-xs text-zinc-400">{cleanReps}/5</span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setCleanReps(0)}
                    className="py-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 font-bold text-xs transition-colors"
                  >
                    Mistake (Reset)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const next = cleanReps + 1;
                      if (next >= 5) {
                        const newBpm = Math.min(240, metronome.bpm + bumpAmount);
                        metronome.setBpm(newBpm);
                        metronome.playChime();
                        setCleanReps(0);
                        showToast(`5 clean reps! Tempo bumped to ${newBpm} BPM.`);
                      } else {
                        setCleanReps(next);
                      }
                    }}
                    className="py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs transition-colors"
                  >
                    +1 Clean Rep
                  </button>
                </div>
              </div>

              {/* Reference Pitch Tuner */}
              <div className="bg-[#14161c] border border-[#252936] rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Radio size={16} className="text-amber-400" /> Reference Guitar Tuner
                  </h3>
                  <label className="flex items-center gap-1.5 text-xs text-zinc-400 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={tunerLoop}
                      onChange={(e) => {
                        setTunerLoop(e.target.checked);
                        if (!e.target.checked) metronome.stopTunerTone();
                      }}
                      className="accent-amber-500"
                    />
                    Loop Tone
                  </label>
                </div>

                <select
                  value={tunerPreset}
                  onChange={(e) => {
                    setTunerPreset(e.target.value);
                    metronome.stopTunerTone();
                  }}
                  className="w-full bg-[#0c0d10] border border-[#252936] rounded-xl px-3 py-2 text-xs font-medium text-zinc-200 focus:border-amber-500 focus:outline-none"
                >
                  {Object.entries(TUNING_PRESETS).map(([key, preset]) => (
                    <option key={key} value={key}>
                      {preset.name}
                    </option>
                  ))}
                </select>

                <div className="grid grid-cols-6 gap-2">
                  {TUNING_PRESETS[tunerPreset].strings.map((st, idx) => {
                    const isPlayingNote = metronome.activeTunerNote === `${st.label}_${idx}`;
                    return (
                      <button
                        key={`${st.label}_${idx}`}
                        type="button"
                        onClick={() => {
                          if (isPlayingNote) {
                            metronome.stopTunerTone();
                          } else {
                            metronome.playTunerTone(`${st.label}_${idx}`, st.freq, tunerLoop);
                          }
                        }}
                        className={`py-3 rounded-xl border flex flex-col items-center justify-center transition-all ${
                          isPlayingNote
                            ? 'bg-amber-500 text-zinc-950 border-amber-400 shadow-lg shadow-amber-500/30 scale-105'
                            : 'bg-[#0c0d10] text-zinc-200 border-[#252936] hover:border-amber-500/60'
                        }`}
                      >
                        <span className="text-sm font-bold">{st.label.replace(/[0-9]/g, '')}</span>
                        <span className={`text-[10px] ${isPlayingNote ? 'text-zinc-900' : 'text-zinc-500'}`}>
                          {Math.round(st.freq)}Hz
                        </span>
                      </button>
                    );
                  })}
                </div>
                {metronome.activeTunerNote && (
                  <button
                    type="button"
                    onClick={metronome.stopTunerTone}
                    className="w-full py-1.5 rounded-lg bg-[#0c0d10] border border-[#252936] text-xs text-zinc-400 hover:text-white"
                  >
                    Stop Reference Tone
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* MODALS */}
      {wizardOpen && (
        <GuidedSessionWizard
          dateKey={selectedDateKey}
          songs={songs}
          metronome={metronome}
          onClose={() => setWizardOpen(false)}
          onComplete={handleSaveGuidedLog}
          onUpdateSession={handleUpdateSession}
        />
      )}

      {editingSong && (
        <SongDetailModal
          song={editingSong.song}
          isNew={editingSong.isNew}
          metronome={metronome}
          onSave={handleSaveSong}
          onDelete={handleDeleteSong}
          onClose={() => setEditingSong(null)}
        />
      )}

      {/* CLOUD SYNC & STORAGE USAGE MODAL */}
      {showStorageModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#14161c] border border-[#252936] rounded-2xl w-full max-w-md p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Cloud size={17} className="text-emerald-400" /> Cloud Sync & Storage
              </h3>
              <button
                type="button"
                onClick={() => setShowStorageModal(false)}
                className="text-zinc-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <Cloud size={14} className="text-emerald-400" /> Cloud Database
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      cloudStatus === 'synced'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {cloudStatus === 'synced' ? 'Connected' : 'Offline Mode'}
                  </span>
                </div>
                <p className="text-zinc-400">
                  Songs ({songs.length}), practice logs ({sessions.length}), Kanban statuses, XP, and AI Coach reports are automatically synced to the cloud database.
                </p>
              </div>

              <div className="bg-[#0c0d10] border border-[#252936] rounded-xl p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                    <HardDrive size={14} className="text-amber-400" /> Local Media (PDFs & Recordings)
                  </span>
                  <span className="font-mono text-amber-300 font-semibold">
                    {formatBytes(mediaStats.totalBytes)}
                  </span>
                </div>
                <p className="text-zinc-400">
                  {mediaStats.count} stored file{mediaStats.count === 1 ? '' : 's'} in IndexedDB
                  {mediaStats.quotaBytes ? ` (browser quota ~${formatBytes(mediaStats.quotaBytes)})` : ''}.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TOAST NOTIFICATION */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-[#1c202a] border border-amber-500/40 text-zinc-100 px-4 py-2.5 rounded-xl shadow-2xl text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={15} className="text-emerald-400" />
          {toast}
        </div>
      )}
    </div>
  );
}