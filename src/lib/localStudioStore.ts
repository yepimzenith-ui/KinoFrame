import { SAMPLE_MEDIA_ASSETS } from '../data/presets';
import {
  AspectRatioId,
  AudioClip,
  EditDocument,
  TimelineClip,
  TimelineOverlayItem,
} from '../types/editor';
import { clamp } from '../utils/timecode';

const PROJECTS_KEY = 'kinoframe_free_projects_v1';
const LEGACY_PROJECTS_KEY = 'kinoframe_local_projects_v1';
const WORKSPACE_OWNER_ID = 'studio-workspace';

export interface LocalSavedAudioClipRef {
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

export interface LocalSavedProjectRecord {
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
  audioClips: LocalSavedAudioClipRef[];
  photoEdits: Record<string, EditDocument>;
  updatedAtMs: number;
  createdAtMs: number;
}

const ALLOWED_ASPECTS: AspectRatioId[] = ['16:9', '9:16', '1:1', '4:5', '2.39:1'];

function readProjectsList(): LocalSavedProjectRecord[] {
  try {
    const raw = window.localStorage.getItem(PROJECTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as LocalSavedProjectRecord[]) : [];
    }
    const legacyRaw = window.localStorage.getItem(LEGACY_PROJECTS_KEY);
    if (legacyRaw) {
      const parsed = JSON.parse(legacyRaw);
      if (Array.isArray(parsed)) {
        return parsed as LocalSavedProjectRecord[];
      }
    }
    return [];
  } catch {
    return [];
  }
}

function writeProjectsList(list: LocalSavedProjectRecord[]): void {
  window.localStorage.setItem(PROJECTS_KEY, JSON.stringify(list));
}

export function localFetchWorkspaceProjects(): LocalSavedProjectRecord[] {
  return readProjectsList().sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function localSaveWorkspaceProject(input: {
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
}): { projectId: string; name: string } {
  const cleanName = input.name.trim().slice(0, 100) || 'Untitled Edit';
  const safeAspect: AspectRatioId = ALLOWED_ASPECTS.includes(input.sequenceAspect)
    ? input.sequenceAspect
    : '16:9';
  const safeClips = input.clips.slice(0, 60);
  const safeOverlays = input.globalOverlays.slice(0, 40);
  const safeAudioClips: LocalSavedAudioClipRef[] = input.audioClips.slice(0, 20).map((ac) => ({
    id: ac.id.slice(0, 128),
    audioAssetId: ac.audioAssetId.slice(0, 128),
    name: (ac.name || 'Audio Track').slice(0, 80),
    startTime: Number(ac.startTime.toFixed(2)),
    trimStart: Number(ac.trimStart.toFixed(2)),
    trimEnd: Number(ac.trimEnd.toFixed(2)),
    volume: Number(clamp(ac.volume, 0, 1).toFixed(2)),
    fadeIn: Number(clamp(ac.fadeIn, 0, 10).toFixed(2)),
    fadeOut: Number(clamp(ac.fadeOut, 0, 10).toFixed(2)),
    muted: Boolean(ac.muted),
  }));

  const safePhotoEdits: Record<string, EditDocument> = {};
  for (const [k, v] of Object.entries(input.photoEdits).slice(0, 30)) {
    safePhotoEdits[k.slice(0, 128)] = v;
  }

  const fallbackSample = SAMPLE_MEDIA_ASSETS[0].id;
  const firstSampleInClips = safeClips.find((c) =>
    SAMPLE_MEDIA_ASSETS.some((s) => s.id === c.assetId)
  )?.assetId;
  const activeAssetId = (input.activeAssetId || fallbackSample).slice(0, 128);
  const previewAssetId =
    input.mode === 'photo'
      ? SAMPLE_MEDIA_ASSETS.some((s) => s.id === activeAssetId)
        ? activeAssetId
        : fallbackSample
      : firstSampleInClips || fallbackSample;

  const list = readProjectsList();
  const nowMs = Date.now();

  if (input.existingProjectId) {
    const idx = list.findIndex((p) => p.id === input.existingProjectId);
    if (idx !== -1) {
      list[idx] = {
        ...list[idx],
        name: cleanName,
        mode: input.mode,
        sequenceAspect: safeAspect,
        beatBpm: Math.round(clamp(input.beatBpm || 120, 40, 240)),
        activeAssetId,
        previewAssetId,
        clipCount: safeClips.length,
        totalDuration: Number(clamp(input.totalDuration || 0, 0, 3600).toFixed(2)),
        clips: safeClips,
        globalOverlays: safeOverlays,
        audioClips: safeAudioClips,
        photoEdits: safePhotoEdits,
        updatedAtMs: nowMs,
      };
      writeProjectsList(list);
      return { projectId: list[idx].id, name: cleanName };
    }
  }

  const projectId = `proj_${nowMs}_${Math.random().toString(36).slice(2, 8)}`;
  const record: LocalSavedProjectRecord = {
    id: projectId,
    ownerId: WORKSPACE_OWNER_ID,
    name: cleanName,
    mode: input.mode,
    sequenceAspect: safeAspect,
    beatBpm: Math.round(clamp(input.beatBpm || 120, 40, 240)),
    activeAssetId,
    previewAssetId,
    clipCount: safeClips.length,
    totalDuration: Number(clamp(input.totalDuration || 0, 0, 3600).toFixed(2)),
    clips: safeClips,
    globalOverlays: safeOverlays,
    audioClips: safeAudioClips,
    photoEdits: safePhotoEdits,
    createdAtMs: nowMs,
    updatedAtMs: nowMs,
  };
  writeProjectsList([record, ...list]);
  return { projectId, name: cleanName };
}

export function localDeleteWorkspaceProject(projectId: string): void {
  const list = readProjectsList();
  writeProjectsList(list.filter((p) => p.id !== projectId));
}
