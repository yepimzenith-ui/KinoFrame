import { SAMPLE_MEDIA_ASSETS } from '../data/presets';
import {
  AspectRatioId,
  AudioAsset,
  AudioClip,
  EditDocument,
  MediaAsset,
  TimelineClip,
  TimelineOverlayItem,
} from '../types/editor';
import { clamp } from '../utils/timecode';

export interface StudioUser {
  uid: string;
  username: string;
  displayName: string;
  photoURL: string | null;
  email?: string | null;
}

export type User = StudioUser;

export const BLUEPRINT_LIMITS = {
  MAX_ID_LEN: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  USERNAME_MIN: 3,
  USERNAME_MAX: 24,
  USERNAME_REGEX: /^[a-z0-9_-]{3,24}$/,
  MAX_DISPLAY_NAME: 80,
  MAX_PROJECT_NAME: 100,
  MIN_BPM: 40,
  MAX_BPM: 240,
  MAX_CLIPS: 60,
  MAX_OVERLAYS: 40,
  MAX_AUDIO_CLIPS: 20,
  MAX_PHOTO_EDITS: 30,
  MAX_DURATION: 3600,
} as const;

const ALLOWED_SEQUENCE_ASPECTS: AspectRatioId[] = ['16:9', '9:16', '1:1', '4:5', '2.39:1'];

// Kept solely in JS memory (never localStorage/sessionStorage) as an iframe fallback alongside the HttpOnly cookie.
let inMemorySessionToken: string | null = null;

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemorySessionToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${inMemorySessionToken}`);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      credentials: 'include',
    });
  } catch {
    throw new Error('Unable to reach the KinoFrame server. Check your connection and try again.');
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }

  if (!response.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error?: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${response.status}).`;
    throw new Error(errMsg);
  }

  return data as T;
}

export interface SavedAudioClipRef {
  id: string;
  audioAssetId: string;
  name: string;
  startTime: number;
  trimStart: number;
  trimEnd: number;
  volume: number;
  fadeIn: number;
  fadeOut: number;
  muted: boolean;
}

export interface SavedProjectRecord {
  id: string;
  ownerId: string;
  name: string;
  mode: 'timeline' | 'photo';
  sequenceAspect: AspectRatioId;
  beatBpm: number;
  activeAssetId: string;
  previewAssetId: string;
  clipCount: number;
  totalDuration: number;
  clips: TimelineClip[];
  globalOverlays: TimelineOverlayItem[];
  audioClips: SavedAudioClipRef[];
  photoEdits: Record<string, EditDocument>;
  updatedAtMs: number;
  createdAtMs: number;
}

export interface UsernameAvailabilityResult {
  available: boolean;
  normalized: string;
  ownedBySelf?: boolean;
  reason?: string;
}

export interface AuthSessionResponse {
  user: StudioUser | null;
  studioDisplayName: string;
  studioUsername: string;
  sessionToken?: string;
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        clean[k] = stripUndefined(v);
      }
    }
    return clean as T;
  }
  return value;
}

function sanitizeSafeId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN);
  return cleaned.length >= 1 ? cleaned : fallback;
}

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

export function validateUsernameFormat(raw: string): {
  valid: boolean;
  normalized: string;
  error?: string;
} {
  const normalized = normalizeUsername(raw);
  if (!normalized) {
    return { valid: false, normalized, error: 'Enter a username.' };
  }
  if (normalized.length < BLUEPRINT_LIMITS.USERNAME_MIN) {
    return {
      valid: false,
      normalized,
      error: `Username must be at least ${BLUEPRINT_LIMITS.USERNAME_MIN} characters.`,
    };
  }
  if (normalized.length > BLUEPRINT_LIMITS.USERNAME_MAX) {
    return {
      valid: false,
      normalized,
      error: `Username must be ${BLUEPRINT_LIMITS.USERNAME_MAX} characters or fewer.`,
    };
  }
  if (!BLUEPRINT_LIMITS.USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Use only lowercase letters, numbers, underscores (_), or hyphens (-).',
    };
  }
  return { valid: true, normalized };
}

export function resolveAuthIdentifier(rawInput: string): {
  valid: boolean;
  username: string;
  error?: string;
} {
  const check = validateUsernameFormat(rawInput);
  if (!check.valid) {
    return {
      valid: false,
      username: check.normalized,
      error: check.error,
    };
  }
  return {
    valid: true,
    username: check.normalized,
  };
}

export function formatDisplayHandle(
  user: StudioUser | null,
  studioUsername?: string,
  studioDisplayName?: string
): string {
  if (!user) return '';
  if (studioUsername) return `@${studioUsername}`;
  if (user.username) return `@${user.username}`;
  if (studioDisplayName) return studioDisplayName;
  if (user.displayName) return user.displayName;
  return 'Creator';
}

export async function fetchSession(): Promise<AuthSessionResponse> {
  return apiRequest<AuthSessionResponse>('/api/auth/session');
}

export async function checkUsernameAvailability(
  rawUsername: string
): Promise<UsernameAvailabilityResult> {
  const format = validateUsernameFormat(rawUsername);
  if (!format.valid) {
    return {
      available: false,
      normalized: format.normalized,
      reason: format.error,
    };
  }

  try {
    return await apiRequest<UsernameAvailabilityResult>(
      `/api/auth/username-available?username=${encodeURIComponent(format.normalized)}`
    );
  } catch {
    return {
      available: false,
      normalized: format.normalized,
      reason: 'Unable to verify username right now.',
    };
  }
}

export async function signUpWithUsername(input: {
  username: string;
  password: string;
  displayName?: string;
}): Promise<AuthSessionResponse> {
  const res = await apiRequest<AuthSessionResponse>('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  if (res.sessionToken) {
    inMemorySessionToken = res.sessionToken;
  }
  return res;
}

export async function loginWithUsername(
  identifier: string,
  password: string
): Promise<AuthSessionResponse> {
  const res = await apiRequest<AuthSessionResponse>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier, password }),
  });
  if (res.sessionToken) {
    inMemorySessionToken = res.sessionToken;
  }
  return res;
}

export async function updateStudioDisplayName(displayName: string): Promise<AuthSessionResponse> {
  return apiRequest<AuthSessionResponse>('/api/auth/profile', {
    method: 'PATCH',
    body: JSON.stringify({ displayName }),
  });
}

export async function logoutSession(): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  } finally {
    inMemorySessionToken = null;
  }
}

export interface SaveProjectInput {
  existingProjectId?: string | null;
  name: string;
  mode: 'timeline' | 'photo';
  sequenceAspect: AspectRatioId;
  beatBpm: number;
  activeAssetId: string;
  totalDuration: number;
  clips: TimelineClip[];
  globalOverlays: TimelineOverlayItem[];
  audioClips: AudioClip[];
  photoEdits: Record<string, EditDocument>;
}

export async function saveProjectToServer(
  input: SaveProjectInput
): Promise<{ projectId: string; name: string }> {
  const cleanName = input.name.trim().slice(0, BLUEPRINT_LIMITS.MAX_PROJECT_NAME) || 'Untitled Edit';
  const safeClips = stripUndefined(input.clips.slice(0, BLUEPRINT_LIMITS.MAX_CLIPS));
  const safeOverlays = stripUndefined(
    input.globalOverlays.slice(0, BLUEPRINT_LIMITS.MAX_OVERLAYS)
  );
  const safeAudioClips: SavedAudioClipRef[] = stripUndefined(
    input.audioClips.slice(0, BLUEPRINT_LIMITS.MAX_AUDIO_CLIPS).map((ac) => ({
      id: sanitizeSafeId(ac.id, `aclip_${Date.now()}`),
      audioAssetId: sanitizeSafeId(ac.audioAssetId, 'audio-lofi'),
      name: (ac.name || 'Audio Track').slice(0, 80),
      startTime: Number(ac.startTime.toFixed(2)),
      trimStart: Number(ac.trimStart.toFixed(2)),
      trimEnd: Number(ac.trimEnd.toFixed(2)),
      volume: Number(clamp(ac.volume, 0, 1).toFixed(2)),
      fadeIn: Number(clamp(ac.fadeIn, 0, 10).toFixed(2)),
      fadeOut: Number(clamp(ac.fadeOut, 0, 10).toFixed(2)),
      muted: Boolean(ac.muted),
    }))
  );

  const photoEditEntries = Object.entries(input.photoEdits).slice(
    0,
    BLUEPRINT_LIMITS.MAX_PHOTO_EDITS
  );
  const safePhotoEdits: Record<string, EditDocument> = {};
  for (const [k, v] of photoEditEntries) {
    safePhotoEdits[k.slice(0, BLUEPRINT_LIMITS.MAX_ID_LEN)] = stripUndefined(v);
  }

  const safeAspect: AspectRatioId = ALLOWED_SEQUENCE_ASPECTS.includes(input.sequenceAspect)
    ? input.sequenceAspect
    : '16:9';

  const firstSampleInClips = safeClips.find((c) =>
    SAMPLE_MEDIA_ASSETS.some((s) => s.id === c.assetId)
  )?.assetId;
  const fallbackSample = SAMPLE_MEDIA_ASSETS[0].id;
  const activeAssetId = (input.activeAssetId || fallbackSample).slice(
    0,
    BLUEPRINT_LIMITS.MAX_ID_LEN
  );
  const previewAssetId =
    input.mode === 'photo'
      ? SAMPLE_MEDIA_ASSETS.some((s) => s.id === activeAssetId)
        ? activeAssetId
        : fallbackSample
      : firstSampleInClips || fallbackSample;

  return apiRequest<{ projectId: string; name: string }>('/api/projects', {
    method: 'POST',
    body: JSON.stringify({
      existingProjectId: input.existingProjectId || null,
      name: cleanName,
      mode: input.mode,
      sequenceAspect: safeAspect,
      beatBpm: Math.round(
        clamp(input.beatBpm || 120, BLUEPRINT_LIMITS.MIN_BPM, BLUEPRINT_LIMITS.MAX_BPM)
      ),
      activeAssetId,
      previewAssetId,
      clipCount: Math.round(safeClips.length),
      totalDuration: Number(
        clamp(input.totalDuration || 0, 0, BLUEPRINT_LIMITS.MAX_DURATION).toFixed(2)
      ),
      clips: safeClips,
      globalOverlays: safeOverlays,
      audioClips: safeAudioClips,
      photoEdits: safePhotoEdits,
    }),
  });
}

export async function fetchUserProjects(): Promise<SavedProjectRecord[]> {
  const res = await apiRequest<{ projects: SavedProjectRecord[] }>('/api/projects');
  return Array.isArray(res.projects) ? res.projects : [];
}

export async function deleteProjectFromServer(projectId: string): Promise<void> {
  await apiRequest<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

export function hydrateProjectAssets(
  project: SavedProjectRecord,
  availableAssets: MediaAsset[],
  audioLibrary: AudioAsset[]
): {
  clips: TimelineClip[];
  audioClips: AudioClip[];
  activeAssetId: string;
  missingLocalCount: number;
} {
  let missingLocalCount = 0;
  const assetIds = new Set(availableAssets.map((a) => a.id));
  const fallbackAssetId = SAMPLE_MEDIA_ASSETS[0].id;

  const clips = project.clips.map((c) => {
    if (assetIds.has(c.assetId)) return c;
    missingLocalCount += 1;
    return {
      ...c,
      assetId: fallbackAssetId,
      kind: 'photo' as const,
    };
  });

  const audioClips: AudioClip[] = [];
  for (const ac of project.audioClips) {
    const matched = audioLibrary.find((a) => a.id === ac.audioAssetId);
    if (!matched) {
      missingLocalCount += 1;
      continue;
    }
    audioClips.push({
      ...ac,
      peaks: matched.peaks,
      src: matched.src,
    });
  }

  const activeAssetId = assetIds.has(project.activeAssetId)
    ? project.activeAssetId
    : fallbackAssetId;

  return { clips, audioClips, activeAssetId, missingLocalCount };
}
