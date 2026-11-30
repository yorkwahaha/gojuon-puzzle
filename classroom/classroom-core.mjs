import {normalizeLesson} from '../src/lesson.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 4;
const STALE_MS = 45_000;
const CONNECTED_MS = 8_000;
export const ROOM_TTL_MS = 4 * 60 * 60 * 1000;
export const MAX_SNAPSHOT_BYTES = 16 * 1024;

const PHASES = new Set(['lobby', 'play', 'review', 'done']);
const ROOM_PATH = new RegExp(`^/rooms/([${CODE_ALPHABET}]{${CODE_LENGTH}})(/join|/resume|/snapshot|/end)?$`);
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{24}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '600',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function randomBytes(size) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function generateCode() {
  const bytes = randomBytes(CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
  return code;
}

function generateToken() {
  const bytes = randomBytes(18);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function roomRoute(request) {
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const match = ROOM_PATH.exec(path);
  return {path, code: match?.[1], action: match?.[2] || ''};
}

function clipString(value, max) {
  if (typeof value !== 'string') return '';
  return value.slice(0, max);
}

function clipInt(value, min, max) {
  if (!Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function sanitizeIdList(raw, max = 100) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.slice(0, max).map((id) => clipString(id, 32)).filter(Boolean))];
}

function sanitizeCounts(raw, keySet) {
  const counts = Object.create(null);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, count] of Object.entries(raw).slice(0, 100)) {
      const safeId = clipString(id, 32);
      if (keySet && !keySet.has(safeId)) continue;
      counts[safeId] = clipInt(count, 0, 999) || 0;
    }
  }
  return counts;
}

function sanitizeReview(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const keys = sanitizeIdList(raw.keys, 8);
  if (!keys.length) return null;
  const keySet = new Set(keys);
  const member = (value) => {
    const id = clipString(value, 32);
    return id && keySet.has(id) ? id : null;
  };
  return {
    keys,
    counts: sanitizeCounts(raw.counts, keySet),
    matched: sanitizeIdList(raw.matched, 8).filter((id) => keySet.has(id)),
    leftId: member(raw.leftId),
    rightId: member(raw.rightId),
    choicePick: clipString(raw.choicePick, 32) || null,
    wrong: Boolean(raw.wrong),
  };
}

export function sanitizeSnapshot(raw, lesson) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const phase = PHASES.has(raw.phase) ? raw.phase : 'lobby';
  const config = lesson || normalizeLesson(raw.config);
  return {
    phase,
    config: config ? {...config, seed: clipInt(raw.config?.seed, 0, 4294967295)} : null,
    placed: sanitizeIdList(raw.placed),
    mistakes: clipInt(raw.mistakes, 0, 999) || 0,
    missCounts: sanitizeCounts(raw.missCounts ?? raw.review?.counts),
    selected: clipString(raw.selected, 32) || null,
    focusSlot: clipString(raw.focusSlot, 32) || null,
    wrongId: clipString(raw.wrongId, 32) || null,
    wrongPieceId: clipString(raw.wrongPieceId, 32) || null,
    startedAt: clipInt(raw.startedAt, 0, Number.MAX_SAFE_INTEGER),
    elapsedMs: clipInt(raw.elapsedMs, 0, Number.MAX_SAFE_INTEGER),
    revision: clipInt(raw.revision, 0, Number.MAX_SAFE_INTEGER),
    review: phase === 'review' ? sanitizeReview(raw.review) : null,
  };
}

export function createSession(now, {code, lesson}) {
  return {
    code,
    lesson,
    inviteToken: lesson ? generateToken() : null,
    teacherToken: generateToken(),
    studentToken: null,
    studentSeenAt: 0,
    ended: false,
    createdAt: now,
    snapshot: null,
    snapshotRevision: -1,
  };
}

export function sessionExpired(session, now) {
  return !session || now - session.createdAt >= ROOM_TTL_MS;
}

function studentConnected(session, now) {
  return Boolean(session?.studentToken && now - session.studentSeenAt <= CONNECTED_MS);
}

export function joinStudent(session, now) {
  if (!session || sessionExpired(session, now)) return {error: 'not_found', status: 404};
  if (session.ended) return {error: 'ended', status: 409};
  if (session.studentToken && now - session.studentSeenAt < STALE_MS) {
    return {error: 'occupied', status: 409};
  }
  session.studentToken = generateToken();
  session.writer = null;
  session.studentSeenAt = now;
  session.snapshot = null;
  session.snapshotRevision = -1;
  return {studentToken: session.studentToken};
}

export function putSnapshot(session, token, raw, now) {
  if (!session || sessionExpired(session, now)) return {error: 'not_found', status: 404};
  if (!token || token !== session.studentToken) return {error: 'unauthorized', status: 401};
  if (session.ended) return {error: 'ended', status: 409};
  if (session.writer && raw?.writer !== session.writer) return {error: 'superseded', status: 409};
  if (session.writer && raw.heartbeat === true) {
    session.studentSeenAt = now;
    return {revision: session.snapshotRevision};
  }
  const snapshot = sanitizeSnapshot(raw, session.lesson);
  if (!snapshot) return {error: 'invalid_snapshot', status: 400};
  const currentRevision = Number.isSafeInteger(session.snapshotRevision) ? session.snapshotRevision : -1;
  const nextRevision = snapshot.revision == null ? currentRevision + 1 : snapshot.revision;
  if (!Number.isSafeInteger(nextRevision)) return {error: 'invalid_snapshot', status: 400};
  if (session.writer && session.snapshotWriter === session.writer && nextRevision === currentRevision) {
    session.studentSeenAt = now;
    return {revision: currentRevision, lesson: session.lesson || null};
  }
  if (nextRevision <= currentRevision) {
    return {error: 'stale_snapshot', status: 409, revision: currentRevision};
  }
  snapshot.revision = nextRevision;
  session.snapshot = snapshot;
  session.snapshotWriter = session.writer || null;
  session.snapshotAt = now;
  session.snapshotRevision = nextRevision;
  session.studentSeenAt = now;
  return {revision: nextRevision, lesson: session.lesson || null};
}

function currentSnapshot(session, now) {
  const snapshot = session.snapshot;
  if (snapshot?.phase !== 'play' || snapshot.elapsedMs == null || !Number.isFinite(session.snapshotAt)) return snapshot;
  return {...snapshot, elapsedMs: snapshot.elapsedMs + Math.max(0, now - session.snapshotAt)};
}

function resumeStudent(session, token, body, now) {
  if (!token || token !== session.studentToken) return {error: 'unauthorized', status: 401};
  if (session.ended) return {error: 'ended', status: 409};
  const writer = body?.writer;
  if (typeof writer !== 'string' || !TOKEN_PATTERN.test(writer)) return {error: 'invalid_writer', status: 400};
  if (session.writer !== writer) {
    if (body.expectedWriter !== (session.writer || null)) return {error: 'superseded', status: 409};
    // Commit any newer offline progress in the same transaction as the handover.
    const draft = body.draft;
    if (session.writer && draft?.writer === session.writer && Number.isSafeInteger(draft.revision)
        && draft.revision > session.snapshotRevision && PHASES.has(draft.phase)) {
      const saved = putSnapshot(session, token, draft, now);
      if (saved.error) return saved;
    }
    session.writer = writer;
  }
  session.studentSeenAt = now;
  return {lesson: session.lesson || null, snapshot: currentSnapshot(session, now), revision: session.snapshotRevision ?? -1};
}

function teacherView(session, token, now) {
  if (!session || sessionExpired(session, now)) return {error: 'not_found', status: 404};
  if (token !== session.teacherToken) return {error: 'unauthorized', status: 401};
  return {
    ended: session.ended,
    studentJoined: Boolean(session.studentToken),
    studentConnected: studentConnected(session, now),
    snapshot: currentSnapshot(session, now),
  };
}

function endSession(session, token, now) {
  if (!session || sessionExpired(session, now)) return {error: 'not_found', status: 404};
  if (token !== session.teacherToken) return {error: 'unauthorized', status: 401};
  session.ended = true;
  return {ended: true};
}

export function json(status, body, headers) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {...CORS, 'Content-Type': 'application/json; charset=utf-8', ...headers},
  });
}

export function preflight() {
  return new Response(null, {status: 204, headers: CORS});
}

export function bearer(request) {
  const header = request.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match && TOKEN_PATTERN.test(match[1]) ? match[1] : '';
}

export async function readJson(request) {
  const length = Number(request.headers.get('content-length'));
  if (Number.isFinite(length) && length > MAX_SNAPSHOT_BYTES) {
    return {error: json(413, {error: 'too_large'})};
  }
  if (!request.body) return {value: null};
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => {});
  }, 8000);
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_SNAPSHOT_BYTES) {
        void reader.cancel().catch(() => {});
        return {error: json(413, {error: 'too_large'})};
      }
      text += decoder.decode(value, {stream: true});
    }
    if (timedOut) return {error: json(408, {error: 'timeout'})};
    text += decoder.decode();
    return {value: JSON.parse(text)};
  } catch {
    return {error: json(400, {error: 'invalid_json'})};
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export async function handleClassroomRequest(request, storage) {
  const {code, action} = roomRoute(request);
  const token = bearer(request);
  if (!action && request.method === 'POST') {
    const lesson = await request.json();
    return storage.transaction(async (txn) => {
      const now = Date.now();
      if (!sessionExpired(await txn.get('session'), now)) return json(409, {error: 'exists'});
      const session = createSession(now, {code, lesson});
      await txn.put('session', session);
      await txn.setAlarm(now + ROOM_TTL_MS);
      return json(201, {code, teacherToken: session.teacherToken, inviteToken: session.inviteToken, lesson});
    });
  }

  const session = await storage.get('session');
  const now = Date.now();
  if (sessionExpired(session, now)) return json(404, {error: 'not_found'});

  if (!action) {
    const result = teacherView(session, token, now);
    return result.error ? json(result.status, {error: result.error}) : json(200, result);
  }

  let snapshot;
  if (action === '/snapshot' || action === '/resume') {
    if (token !== session.studentToken) return json(401, {error: 'unauthorized'});
    if (session.ended) return json(409, {error: 'ended'});
    if (action === '/resume' && request.method === 'GET') return json(200, {writer: session.writer || null});
    const parsed = await readJson(request);
    if (parsed.error) return parsed.error;
    snapshot = parsed.value;
  }

  // Reading a request body yields to other requests. Check the current seat and end state at commit time.
  return storage.transaction(async (txn) => {
    const current = await txn.get('session');
    const now = Date.now();
    if (sessionExpired(current, now)) return json(404, {error: 'not_found'});
    let result;
    if (action === '/join') {
      if (!token || token !== current.inviteToken) return json(403, {error: 'invalid_invite'});
      result = joinStudent(current, now);
    } else if (action === '/resume') {
      result = resumeStudent(current, token, snapshot, now);
    } else if (action === '/snapshot') {
      result = putSnapshot(current, token, snapshot, now);
    } else {
      result = endSession(current, token, now);
    }
    if (result.error) return json(result.status, {error: result.error, revision: result.revision});
    await txn.put('session', current);
    return json(200, result);
  });
}
