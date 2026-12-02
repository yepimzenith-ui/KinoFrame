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
import {
  localDeleteWorkspaceProject,
  localFetchWorkspaceProjects,
  localSaveWorkspaceProject,
} from './localStudioStore';

export const BLUEPRINT_LIMITS = {
  MAX_ID_LEN: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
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

let backendStaticFallback = false;

class BackendUnavailableError extends Error {
  constructor() {
    super('Backend API route unavailable in static hosting mode.');
    this.name = 'BackendUnavailableError';
  }
}

function isBackendUnavailable(err: unknown): boolean {
  return err instanceof BackendUnavailableError;
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  if (backendStaticFallback) {
    throw new BackendUnavailableError();
  }

  const headers = new Headers(init?.headers || {});
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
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

  if (response.status === 404 || response.status === 405 || response.status === 501) {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      backendStaticFallback = true;
      throw new BackendUnavailableError();
    }
    if (response.status === 405 || response.status === 501) {
      backendStaticFallback = true;
      throw new BackendUnavailableError();
    }
  }

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    backendStaticFallback = true;
    throw new BackendUnavailableError();
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    backendStaticFallback = true;
    throw new BackendUnavailableError();
  }

  if (data === null || typeof data !== 'object') {
    backendStaticFallback = true;
    throw new BackendUnavailableError();
  }

  if (!response.ok) {
    const errMsg =
      'error' in data && typeof (data as { error?: unknown }).error === 'string'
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

  try {
    return await apiRequest<{ projectId: string; name: string }>('/api/projects', {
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
  } catch (err) {
    if (isBackendUnavailable(err)) {
      return localSaveWorkspaceProject(input);
    }
    throw err;
  }
}

export async function fetchUserProjects(): Promise<SavedProjectRecord[]> {
  try {
    const res = await apiRequest<{ projects: SavedProjectRecord[] }>('/api/projects');
    return Array.isArray(res.projects) ? res.projects : [];
  } catch (err) {
    if (isBackendUnavailable(err)) {
      return localFetchWorkspaceProjects();
    }
    throw err;
  }
}

export async function deleteProjectFromServer(projectId: string): Promise<void> {
  try {
    await apiRequest<{ ok: boolean }>(`/api/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE',
    });
  } catch (err) {
    if (isBackendUnavailable(err)) {
      localDeleteWorkspaceProject(projectId);
      return;
    }
    throw err;
  }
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
