import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';

const PORT = Number(process.env.PORT) || 3000;
const SESSION_COOKIE_NAME = 'kf_session';
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
const USERNAME_REGEX = /^[a-z0-9_-]{3,24}$/;
const SAFE_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const ALLOWED_MODES = new Set(['timeline', 'photo']);
const ALLOWED_ASPECTS = new Set(['16:9', '9:16', '1:1', '4:5', '2.39:1']);

// Ephemeral fallback avoids committing or hardcoding literal secrets.
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim().length >= 16
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

const DUMMY_PASSWORD_HASH = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

interface UserRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at_ms: number;
  updated_at_ms: number;
}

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

interface AuthenticatedRequest extends Request {
  authUser?: {
    uid: string;
    username: string;
    displayName: string;
  };
  authUsedCookie?: boolean;
}

function initDatabase(): DatabaseSync {
  const dataDir = path.resolve(process.cwd(), '.data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'kinoframe.db');
  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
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
      updated_at_ms INTEGER NOT NULL,
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_projects_owner_updated
      ON projects (owner_id, updated_at_ms DESC);
  `);

  return db;
}

const db = initDatabase();

const stmtGetUserById = db.prepare(
  'SELECT id, username, display_name, password_hash, created_at_ms, updated_at_ms FROM users WHERE id = ?'
);
const stmtGetUserByUsername = db.prepare(
  'SELECT id, username, display_name, password_hash, created_at_ms, updated_at_ms FROM users WHERE username = ?'
);
const stmtInsertUser = db.prepare(
  'INSERT INTO users (id, username, display_name, password_hash, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?)'
);
const stmtUpdateDisplayName = db.prepare(
  'UPDATE users SET display_name = ?, updated_at_ms = ? WHERE id = ?'
);

const stmtListProjectsByOwner = db.prepare(
  'SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at_ms DESC'
);
const stmtGetProjectById = db.prepare('SELECT * FROM projects WHERE id = ?');
const stmtInsertProject = db.prepare(`
  INSERT INTO projects (
    id, owner_id, name, mode, sequence_aspect, beat_bpm,
    active_asset_id, preview_asset_id, clip_count, total_duration,
    clips_json, global_overlays_json, audio_clips_json, photo_edits_json,
    created_at_ms, updated_at_ms
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const stmtUpdateProject = db.prepare(`
  UPDATE projects SET
    name = ?, mode = ?, sequence_aspect = ?, beat_bpm = ?,
    active_asset_id = ?, preview_asset_id = ?, clip_count = ?, total_duration = ?,
    clips_json = ?, global_overlays_json = ?, audio_clips_json = ?, photo_edits_json = ?,
    updated_at_ms = ?
  WHERE id = ? AND owner_id = ?
`);
const stmtDeleteProject = db.prepare('DELETE FROM projects WHERE id = ? AND owner_id = ?');

function normalizeUsernameInput(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

function validateUsername(raw: unknown): { valid: boolean; normalized: string; error?: string } {
  const normalized = normalizeUsernameInput(raw);
  if (!normalized) {
    return { valid: false, normalized, error: 'Enter a username.' };
  }
  if (normalized.length < 3) {
    return { valid: false, normalized, error: 'Username must be at least 3 characters.' };
  }
  if (normalized.length > 24) {
    return { valid: false, normalized, error: 'Username must be 24 characters or fewer.' };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Use only lowercase letters, numbers, underscores (_), or hyphens (-).',
    };
  }
  return { valid: true, normalized };
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length);
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function signSessionToken(uid: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payloadObj = {
    uid,
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifySessionToken(token: string): string | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return null;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      uid?: unknown;
      exp?: unknown;
    };
    if (typeof decoded.uid !== 'string' || typeof decoded.exp !== 'number') {
      return null;
    }
    if (decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded.uid;
  } catch {
    return null;
  }
}

function parseCookies(headerValue: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headerValue) return result;
  for (const part of headerValue.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (key) {
      result[key] = decodeURIComponent(val);
    }
  }
  return result;
}

function isHttpsRequest(req: Request): boolean {
  const forwarded = req.headers['x-forwarded-proto'];
  if (typeof forwarded === 'string') {
    return forwarded.split(',')[0].trim().toLowerCase() === 'https';
  }
  return Boolean(req.secure);
}

function buildCookieHeader(req: Request, value: string, maxAgeSeconds: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

function setSessionCookie(req: Request, res: Response, token: string): void {
  res.setHeader('Set-Cookie', buildCookieHeader(req, token, SESSION_TTL_SECONDS));
}

function clearSessionCookie(req: Request, res: Response): void {
  res.setHeader('Set-Cookie', buildCookieHeader(req, '', 0));
}

function extractSessionFromRequest(req: Request): { uid: string | null; usedCookie: boolean } {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearerToken = authHeader.slice(7).trim();
    const uid = verifySessionToken(bearerToken);
    if (uid) return { uid, usedCookie: false };
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME];
  if (cookieToken) {
    const uid = verifySessionToken(cookieToken);
    if (uid) return { uid, usedCookie: true };
  }

  return { uid: null, usedCookie: false };
}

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

function attachAuth(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  const { uid, usedCookie } = extractSessionFromRequest(req);
  if (uid) {
    const row = stmtGetUserById.get(uid) as UserRow | undefined;
    if (row) {
      req.authUser = {
        uid: row.id,
        username: row.username,
        displayName: row.display_name,
      };
      req.authUsedCookie = usedCookie;
    }
  }
  next();
}

function requireAuthMiddleware(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required. Please log in or create an account.' });
    return;
  }
  if (req.authUsedCookie && req.method !== 'GET' && !verifyMutationOrigin(req)) {
    res.status(403).json({ error: 'Cross-site request blocked.' });
    return;
  }
  next();
}

function formatClientUser(user: { uid: string; username: string; displayName: string }) {
  return {
    uid: user.uid,
    username: user.username,
    displayName: user.displayName,
    photoURL: null,
  };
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
  app.use('/api', express.json({ limit: '4mb' }));
  app.use('/api', attachAuth);

  // Auth routes
  app.get('/api/auth/session', (req: AuthenticatedRequest, res: Response) => {
    if (!req.authUser) {
      res.json({ user: null, studioDisplayName: '', studioUsername: '' });
      return;
    }
    res.json({
      user: formatClientUser(req.authUser),
      studioDisplayName: req.authUser.displayName,
      studioUsername: req.authUser.username,
    });
  });

  app.get('/api/auth/username-available', (req: AuthenticatedRequest, res: Response) => {
    const raw = req.query.username;
    const check = validateUsername(raw);
    if (!check.valid) {
      res.json({
        available: false,
        normalized: check.normalized,
        reason: check.error,
      });
      return;
    }

    const existing = stmtGetUserByUsername.get(check.normalized) as UserRow | undefined;
    if (!existing) {
      res.json({ available: true, normalized: check.normalized });
      return;
    }
    if (req.authUser && existing.id === req.authUser.uid) {
      res.json({
        available: true,
        ownedBySelf: true,
        normalized: check.normalized,
        reason: 'This is your current username.',
      });
      return;
    }
    res.json({
      available: false,
      normalized: check.normalized,
      reason: `@${check.normalized} is already taken.`,
    });
  });

  app.post('/api/auth/signup', (req: AuthenticatedRequest, res: Response) => {
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const usernameCheck = validateUsername(body.username);
    if (!usernameCheck.valid) {
      res.status(400).json({ error: usernameCheck.error || 'Invalid username.' });
      return;
    }

    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || !password.trim()) {
      res.status(400).json({ error: 'Password cannot be blank or spaces only.' });
      return;
    }
    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long.' });
      return;
    }
    if (password.length > 128) {
      res.status(400).json({ error: 'Password must be 128 characters or fewer.' });
      return;
    }

    const existing = stmtGetUserByUsername.get(usernameCheck.normalized) as UserRow | undefined;
    if (existing) {
      res.status(409).json({
        error: `@${usernameCheck.normalized} is already taken. Please choose another username.`,
      });
      return;
    }

    const rawDisplay = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    const displayName = (rawDisplay || usernameCheck.normalized).slice(0, 80);
    const uid = `usr_${crypto.randomUUID().replace(/-/g, '')}`;
    const nowMs = Date.now();
    const passwordHash = hashPassword(password);

    try {
      stmtInsertUser.run(uid, usernameCheck.normalized, displayName, passwordHash, nowMs, nowMs);
    } catch {
      res.status(409).json({
        error: `@${usernameCheck.normalized} is already taken. Please choose another username.`,
      });
      return;
    }

    const token = signSessionToken(uid);
    setSessionCookie(req, res, token);

    const userPayload = formatClientUser({
      uid,
      username: usernameCheck.normalized,
      displayName,
    });
    res.status(201).json({
      user: userPayload,
      studioDisplayName: displayName,
      studioUsername: usernameCheck.normalized,
      sessionToken: token,
    });
  });

  app.post('/api/auth/login', (req: AuthenticatedRequest, res: Response) => {
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    const body = (req.body || {}) as Record<string, unknown>;
    const rawIdentifier = typeof body.identifier === 'string' ? body.identifier : '';
    const usernameCheck = validateUsername(rawIdentifier);
    const password = typeof body.password === 'string' ? body.password : '';

    if (!usernameCheck.valid) {
      res.status(400).json({ error: usernameCheck.error || 'Enter a valid username.' });
      return;
    }
    if (!password || !password.trim()) {
      res.status(400).json({ error: 'Please enter your password.' });
      return;
    }

    const row = stmtGetUserByUsername.get(usernameCheck.normalized) as UserRow | undefined;
    if (!row) {
      verifyPassword(password, DUMMY_PASSWORD_HASH);
      res.status(401).json({
        error: 'Incorrect username or password. Please check your credentials and try again.',
      });
      return;
    }

    const valid = verifyPassword(password, row.password_hash);
    if (!valid) {
      res.status(401).json({
        error: 'Incorrect username or password. Please check your credentials and try again.',
      });
      return;
    }

    const token = signSessionToken(row.id);
    setSessionCookie(req, res, token);

    res.json({
      user: formatClientUser({
        uid: row.id,
        username: row.username,
        displayName: row.display_name,
      }),
      studioDisplayName: row.display_name,
      studioUsername: row.username,
      sessionToken: token,
    });
  });

  app.patch('/api/auth/profile', requireAuthMiddleware, (req: AuthenticatedRequest, res: Response) => {
    const user = req.authUser!;
    const body = (req.body || {}) as Record<string, unknown>;
    const rawName = typeof body.displayName === 'string' ? body.displayName.trim() : '';
    if (!rawName) {
      res.status(400).json({ error: 'Please enter a studio display name.' });
      return;
    }
    const cleanName = rawName.slice(0, 80);
    stmtUpdateDisplayName.run(cleanName, Date.now(), user.uid);
    res.json({
      user: formatClientUser({
        uid: user.uid,
        username: user.username,
        displayName: cleanName,
      }),
      studioDisplayName: cleanName,
      studioUsername: user.username,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    if (!verifyMutationOrigin(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Protected project routes
  app.get('/api/projects', requireAuthMiddleware, (req: AuthenticatedRequest, res: Response) => {
    const rows = stmtListProjectsByOwner.all(req.authUser!.uid) as unknown as ProjectRow[];
    res.json({ projects: rows.map(mapProjectRow) });
  });

  app.post('/api/projects', requireAuthMiddleware, (req: AuthenticatedRequest, res: Response) => {
    const ownerId = req.authUser!.uid;
    const body = (req.body || {}) as Record<string, unknown>;
    const sanitized = sanitizeProjectPayload(body);

    const requestedId =
      typeof body.existingProjectId === 'string' && SAFE_ID_REGEX.test(body.existingProjectId)
        ? body.existingProjectId
        : null;

    const nowMs = Date.now();

    if (requestedId) {
      const existing = stmtGetProjectById.get(requestedId) as ProjectRow | undefined;
      if (!existing || existing.owner_id !== ownerId) {
        res.status(404).json({ error: 'Project not found or access denied.' });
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
        ownerId
      );
      res.json({ projectId: requestedId, name: sanitized.name });
      return;
    }

    const projectId = `proj_${nowMs}_${crypto.randomBytes(4).toString('hex')}`;
    stmtInsertProject.run(
      projectId,
      ownerId,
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

  app.delete('/api/projects/:id', requireAuthMiddleware, (req: AuthenticatedRequest, res: Response) => {
    const projectId = String(req.params.id || '');
    if (!SAFE_ID_REGEX.test(projectId)) {
      res.status(400).json({ error: 'Invalid project ID.' });
      return;
    }
    const existing = stmtGetProjectById.get(projectId) as ProjectRow | undefined;
    if (!existing || existing.owner_id !== req.authUser!.uid) {
      res.status(404).json({ error: 'Project not found or access denied.' });
      return;
    }
    stmtDeleteProject.run(projectId, req.authUser!.uid);
    res.json({ ok: true });
  });

  const isProd =
    process.env.NODE_ENV === 'production' || process.env.npm_lifecycle_event === 'start';

  if (isProd) {
    const distDir = path.resolve(process.cwd(), 'dist');
    const indexHtmlPath = path.join(distDir, 'index.html');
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
