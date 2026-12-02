import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';

const PORT = Number(process.env.PORT) || 3000;
const WORKSPACE_OWNER_ID = 'studio-workspace';
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_MODES = new Set(['timeline', 'photo']);
const ALLOWED_ASPECTS = new Set(['16:9', '9:16', '1:1', '4:5', '2.39:1']);

interface ProjectRow {
  id: string;
  owner_id: string;
  name: string;
  mode: string;
  sequence_aspect: string;
  beat_bpm: number;
  active_asset_id: string;
  preview_asset_id: string;
  clip_count: number;
  total_duration: number;
  clips_json: string;
  global_overlays_json: string;
  audio_clips_json: string;
  photo_edits_json: string;
  created_at_ms: number;
  updated_at_ms: number;
}

function initDatabase(): DatabaseSync {
  const dataDir = path.resolve(process.cwd(), '.data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'kinoframe.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = OFF;

    CREATE TABLE IF NOT EXISTS workspace_projects (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      name TEXT NOT NULL,
      mode TEXT NOT NULL,
      sequence_aspect TEXT NOT NULL,
      beat_bpm INTEGER NOT NULL,
      active_asset_id TEXT NOT NULL,
      preview_asset_id TEXT NOT NULL,
      clip_count INTEGER NOT NULL,
      total_duration REAL NOT NULL,
      clips_json TEXT NOT NULL,
      global_overlays_json TEXT NOT NULL,
      audio_clips_json TEXT NOT NULL,
      photo_edits_json TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workspace_projects_owner_updated
      ON workspace_projects (owner_id, updated_at_ms DESC);
  `);

  return db;
}

const db = initDatabase();

const stmtListProjects = db.prepare(
  'SELECT * FROM workspace_projects WHERE owner_id = ? ORDER BY updated_at_ms DESC'
);
const stmtGetProjectById = db.prepare('SELECT * FROM workspace_projects WHERE id = ?');
const stmtInsertProject = db.prepare(`
  INSERT INTO workspace_projects (
    id, owner_id, name, mode, sequence_aspect, beat_bpm,
    active_asset_id, preview_asset_id, clip_count, total_duration,
    clips_json, global_overlays_json, audio_clips_json, photo_edits_json,
    created_at_ms, updated_at_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const stmtUpdateProject = db.prepare(`
  UPDATE workspace_projects SET
    name = ?, mode = ?, sequence_aspect = ?, beat_bpm = ?,
    active_asset_id = ?, preview_asset_id = ?, clip_count = ?, total_duration = ?,
    clips_json = ?, global_overlays_json = ?, audio_clips_json = ?, photo_edits_json = ?,
    updated_at_ms = ?
  WHERE id = ? AND owner_id = ?
`);
const stmtDeleteProject = db.prepare(
  'DELETE FROM workspace_projects WHERE id = ? AND owner_id = ?'
);

function verifyMutationOrigin(req: Request): boolean {
  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    return true;
  }
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] || req.headers.host) as string | undefined;
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host.split(',')[0].trim();
  } catch {
    return false;
  }
}

function mapProjectRow(row: ProjectRow) {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    mode: row.mode === 'photo' ? 'photo' : 'timeline',
    sequenceAspect: row.sequence_aspect,
    beatBpm: row.beat_bpm,
    activeAssetId: row.active_asset_id,
    previewAssetId: row.preview_asset_id,
    clipCount: row.clip_count,
    totalDuration: row.total_duration,
    clips: JSON.parse(row.clips_json),
    globalOverlays: JSON.parse(row.global_overlays_json),
    audioClips: JSON.parse(row.audio_clips_json),
    photoEdits: JSON.parse(row.photo_edits_json),
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
  };
}

function sanitizeProjectPayload(body: Record<string, unknown>) {
  const rawName = typeof body.name === 'string' ? body.name.trim() : '';
  const name = rawName.slice(0, 100) || 'Untitled Edit';
  const mode = typeof body.mode === 'string' && ALLOWED_MODES.has(body.mode) ? body.mode : 'timeline';
  const sequenceAspect =
    typeof body.sequenceAspect === 'string' && ALLOWED_ASPECTS.has(body.sequenceAspect)
      ? body.sequenceAspect
      : '16:9';

  const rawBpm = Number(body.beatBpm);
  const beatBpm = Number.isFinite(rawBpm) ? Math.min(240, Math.max(40, Math.round(rawBpm))) : 120;

  const activeAssetId =
    typeof body.activeAssetId === 'string' && body.activeAssetId.trim()
      ? body.activeAssetId.trim().slice(0, 128)
      : 'sample-tokyo';
  const previewAssetId =
    typeof body.previewAssetId === 'string' && body.previewAssetId.trim()
      ? body.previewAssetId.trim().slice(0, 128)
      : 'sample-tokyo';

  const clips = Array.isArray(body.clips) ? body.clips.slice(0, 60) : [];
  const globalOverlays = Array.isArray(body.globalOverlays) ? body.globalOverlays.slice(0, 40) : [];
  const audioClips = Array.isArray(body.audioClips) ? body.audioClips.slice(0, 20) : [];

  const rawPhotoEdits =
    body.photoEdits && typeof body.photoEdits === 'object' && !Array.isArray(body.photoEdits)
      ? (body.photoEdits as Record<string, unknown>)
      : {};
  const photoEdits: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawPhotoEdits).slice(0, 30)) {
    photoEdits[k.slice(0, 128)] = v;
  }

  const rawDuration = Number(body.totalDuration);
  const totalDuration = Number.isFinite(rawDuration)
    ? Number(Math.min(3600, Math.max(0, rawDuration)).toFixed(2))
    : 0;

  return {
    name,
    mode,
    sequenceAspect,
    beatBpm,
    activeAssetId,
    previewAssetId,
    clipCount: clips.length,
    totalDuration,
    clipsJson: JSON.stringify(clips),
    globalOverlaysJson: JSON.stringify(globalOverlays),
    audioClipsJson: JSON.stringify(audioClips),
    photoEditsJson: JSON.stringify(photoEdits),
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use('/api', (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '4mb' }));

  // Open Studio Workspace Project routes (free & unlocked)
  app.get('/api/projects', (_req: Request, res: Response) => {
    const rows = stmtListProjects.all(WORKSPACE_OWNER_ID) as unknown as ProjectRow[];
    res.json({ projects: rows.map(mapProjectRow) });
  });

  app.post('/api/projects', (req: Request, res: Response) => {
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const sanitized = sanitizeProjectPayload(body);

    const requestedId =
      typeof body.existingProjectId === 'string' && SAFE_ID_REGEX.test(body.existingProjectId)
        ? body.existingProjectId
        : null;

    const nowMs = Date.now();

    if (requestedId) {
      const existing = stmtGetProjectById.get(requestedId) as ProjectRow | undefined;
      if (!existing || existing.owner_id !== WORKSPACE_OWNER_ID) {
        res.status(404).json({ error: 'Project not found.' });
        return;
      }
      stmtUpdateProject.run(
        sanitized.name,
        sanitized.mode,
        sanitized.sequenceAspect,
        sanitized.beatBpm,
        sanitized.activeAssetId,
        sanitized.previewAssetId,
        sanitized.clipCount,
        sanitized.totalDuration,
        sanitized.clipsJson,
        sanitized.globalOverlaysJson,
        sanitized.audioClipsJson,
        sanitized.photoEditsJson,
        nowMs,
        requestedId,
        WORKSPACE_OWNER_ID
      );
      res.json({ projectId: requestedId, name: sanitized.name });
      return;
    }

    const projectId = `proj_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    stmtInsertProject.run(
      projectId,
      WORKSPACE_OWNER_ID,
      sanitized.name,
      sanitized.mode,
      sanitized.sequenceAspect,
      sanitized.beatBpm,
      sanitized.activeAssetId,
      sanitized.previewAssetId,
      sanitized.clipCount,
      sanitized.totalDuration,
      sanitized.clipsJson,
      sanitized.globalOverlaysJson,
      sanitized.audioClipsJson,
      sanitized.photoEditsJson,
      nowMs,
      nowMs
    );
    res.status(201).json({ projectId, name: sanitized.name });
  });

  app.delete('/api/projects/:id', (req: Request, res: Response) => {
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const projectId = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const existing = stmtGetProjectById.get(projectId) as ProjectRow | undefined;
    if (!existing || existing.owner_id !== WORKSPACE_OWNER_ID) {
      res.status(404).json({ error: 'Project not found.' });
      return;
    }
    stmtDeleteProject.run(projectId, WORKSPACE_OWNER_ID);
    res.json({ ok: true });
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const indexHtmlPath = path.join(distDir, 'index.html');
  const runningUnderTsx =
    process.env.npm_lifecycle_event === 'dev' ||
    process.execArgv.some((arg) => arg.includes('tsx'));
  const isProd =
    process.env.NODE_ENV === 'production' ||
    process.env.npm_lifecycle_event === 'start' ||
    (!runningUnderTsx && fs.existsSync(indexHtmlPath));

  if (isProd) {
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(indexHtmlPath);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KinoFrame server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
