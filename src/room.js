import { normalizeLesson } from './lesson.js';

const PRODUCTION_API = 'https://gojuon-puzzle-classroom.yorkwahaha.workers.dev';
const PUBLIC_GAME_ORIGIN = 'https://yorkwahaha.github.io/gojuon-puzzle';
const STUDENT_KEY = 'gojuon_classroom_student';
const TEACHER_KEY = 'gojuon_classroom_teacher';
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{24}$/;
const FETCH_MS = 8000;

export const HEARTBEAT_MS = 1500;

export function parseRoomFromUrl(search = window.location.search, hash = window.location.hash) {
  const query = new URLSearchParams(search);
  const room = (query.get('room') || '').trim().toUpperCase();
  const invite = new URLSearchParams(hash.slice(1)).get('invite');
  return {
    room: CODE_RE.test(room) ? room : null,
    invite: TOKEN_RE.test(invite || '') ? invite : null,
  };
}

function isLoopbackHost(hostname = window.location.hostname) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

function publicGameOrigin() {
  const override = import.meta.env.VITE_PUBLIC_GAME_ORIGIN;
  if (typeof override === 'string' && override.trim()) {
    return override.trim().replace(/\/+$/, '');
  }
  return PUBLIC_GAME_ORIGIN;
}

// 本機老師仍要交出學生打得開的網址；Zoom 連不到 localhost。
// 要在本機對測未發布的頁面時，把 VITE_PUBLIC_GAME_ORIGIN 設成 http://localhost:5173。
function gameOrigin() {
  if (isLoopbackHost()) return publicGameOrigin();
  const url = new URL(window.location.href);
  const path = url.pathname.replace(/\/teacher\.html$/i, '/').replace(/\/index\.html$/i, '/');
  return `${url.origin}${path.replace(/\/+$/, '')}`;
}

// Only used to resume an already authenticated room created before server-side assignments.
export function parseLesson(search = window.location.search) {
  const query = new URLSearchParams(search);
  if (!query.get('mode')) return null;
  return normalizeLesson({
    chartId: query.get('chart'),
    modeId: query.get('mode'),
    sizeId: query.get('size'),
    shape: query.get('shape'),
    puzzleId: query.get('puzzle'),
  });
}

export function studentLink({code, inviteToken}) {
  const url = new URL(`${gameOrigin()}/`);
  url.searchParams.set('room', code);
  url.hash = new URLSearchParams({invite: inviteToken}).toString();
  return url.href;
}

function roomApiBase() {
  const env = import.meta.env.VITE_CLASSROOM_API;
  if (typeof env === 'string' && env.trim()) return env.trim().replace(/\/+$/, '');
  return PRODUCTION_API;
}

async function api(path, { method = 'GET', token, body } = {}) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), FETCH_MS);
  try {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${roomApiBase()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      redirect: 'error',
      cache: 'no-store',
    });
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { ok: response.ok, status: response.status, data };
  } finally {
    window.clearTimeout(timer);
  }
}

const studentTokens = new Map();

function studentTokenKey(code, invite) {
  return `${STUDENT_KEY}:${code}${invite ? `:${invite}` : ''}`;
}

function readStudentToken(code, invite) {
  const key = studentTokenKey(code, invite);
  if (studentTokens.has(key)) return studentTokens.get(key);
  try {
    const token = sessionStorage.getItem(key) || (invite ? '' : localStorage.getItem(key));
    return TOKEN_RE.test(token || '') ? token : '';
  } catch {
    return '';
  }
}

function writeStudentToken(code, invite, token) {
  const key = studentTokenKey(code, invite);
  studentTokens.set(key, token);
  try {
    sessionStorage.setItem(key, token);
  } catch {
    // ignore
  }
}

export function readTeacherSession() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(TEACHER_KEY) || 'null');
    if (parsed && typeof parsed.code === 'string' && CODE_RE.test(parsed.code)
        && typeof parsed.teacherToken === 'string' && TOKEN_RE.test(parsed.teacherToken)) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function writeTeacherSession(session) {
  try {
    sessionStorage.setItem(TEACHER_KEY, JSON.stringify(session));
  } catch {
    // ignore
  }
}

const lastSnapshot = new Map();
const snapshotQueues = new Map();
const snapshotRevisions = new Map();

function nextSnapshotRevision(room) {
  const next = (snapshotRevisions.get(room) ?? -1) + 1;
  snapshotRevisions.set(room, next);
  return next;
}

function syncSnapshotRevision(room, revision) {
  if (!Number.isSafeInteger(revision) || revision < 0) return;
  const current = snapshotRevisions.get(room) ?? -1;
  if (revision > current) snapshotRevisions.set(room, revision);
}

function clearStudentToken(code, invite) {
  const key = studentTokenKey(code, invite);
  studentTokens.delete(key);
  try {
    if (!invite) localStorage.removeItem(key);
  } catch {
    // ignore
  }
  try {
    sessionStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export async function createRoom(lesson) {
  const result = await api('/rooms', { method: 'POST', body: lesson });
  const session = result.data;
  if (!result.ok || !CODE_RE.test(session?.code || '') || !TOKEN_RE.test(session?.teacherToken || '')
      || !TOKEN_RE.test(session?.inviteToken || '') || !session?.lesson) {
    throw new Error(result.data?.error || 'create_failed');
  }
  writeTeacherSession(session);
  return session;
}

async function joinRoom(code, invite) {
  if (!invite) throw new Error('invalid_invite');
  const result = await api(`/rooms/${code}/join`, { method: 'POST', token: invite });
  if (!result.ok || !TOKEN_RE.test(result.data?.studentToken || '')) {
    throw new Error(result.data?.error || 'join_failed');
  }
  writeStudentToken(code, invite, result.data.studentToken);
  return result.data.studentToken;
}

export async function endRoom({code, teacherToken}) {
  const result = await api(`/rooms/${code}/end`, { method: 'POST', token: teacherToken });
  if (!result.ok) {
    throw new Error(result.data?.error || 'end_failed');
  }
}

async function sendSnapshot(room, invite, payload) {
  let token = readStudentToken(room, invite) || await joinRoom(room, invite);

  const submit = () => {
    const body = { ...payload, revision: nextSnapshotRevision(room) };
    return api(`/rooms/${room}/snapshot`, { method: 'PUT', token, body });
  };

  let result = await submit();
  if (result.status === 401) {
    clearStudentToken(room, invite);
    token = await joinRoom(room, invite);
    result = await submit();
  }
  if (result.status === 409 && result.data?.error === 'stale_snapshot') {
    syncSnapshotRevision(room, result.data?.revision);
    result = await submit();
  }
  if (!result.ok || !result.data) throw new Error(result.data?.error || 'put_failed');
  syncSnapshotRevision(room, result.data?.revision);
  return result.data;
}

export async function patchRoom(room, invite, data) {
  const previous = lastSnapshot.get(room) || {};
  const next = { ...previous, ...data };
  lastSnapshot.set(room, next);

  const pending = snapshotQueues.get(room);
  if (pending) {
    pending.latest = next;
    return pending.promise;
  }

  const job = { latest: null, promise: null };
  job.promise = (async () => {
    let payload = next;
    let lastResult = null;
    while (payload) {
      const sending = payload;
      job.latest = null;
      try {
        lastResult = await sendSnapshot(room, invite, sending);
      } catch (error) {
        if (!job.latest) throw error;
      }
      payload = job.latest;
    }
    if (snapshotQueues.get(room) === job) snapshotQueues.delete(room);
    return lastResult;
  })().catch((error) => {
    if (snapshotQueues.get(room) === job) snapshotQueues.delete(room);
    throw error;
  });
  snapshotQueues.set(room, job);
  return job.promise;
}

function mapTeacherRoom(data) {
  return {
    phase: data?.studentJoined ? 'lobby' : 'empty',
    ...data?.snapshot,
    studentConnected: Boolean(data?.studentConnected),
    ended: Boolean(data?.ended),
  };
}

export function subscribeRoom({code, teacherToken}, onData) {
  let stopped = false;
  let timer = 0;
  let delay = 800;
  let last = null;
  const markOffline = () => {
    delay = Math.min(delay * 2, 8000);
    onData({ ...last, error: 'offline' });
  };
  const tick = async () => {
    if (stopped) return;
    try {
      const result = await api(`/rooms/${code}`, { token: teacherToken });
      if (stopped) return;
      if (result.ok && result.data) {
        delay = 800;
        last = mapTeacherRoom(result.data);
        onData(last);
        if (last.ended) return;
      } else if (result.status === 401 || result.status === 404) {
        onData({ error: result.status === 404 ? 'not_found' : 'unauthorized' });
        return;
      } else {
        markOffline();
      }
    } catch {
      if (stopped) return;
      markOffline();
    }
    if (!stopped) timer = window.setTimeout(tick, delay);
  };
  void tick();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
  };
}

export function lobbySnapshot({ modeId, chartId, puzzleId, sizeId, shape = 'jigsaw' }) {
  return {
    phase: 'lobby',
    config: { modeId, chartId, puzzleId, sizeId, shape, seed: null },
    placed: [],
    mistakes: 0,
    selected: null,
    focusSlot: null,
    wrongId: null,
    wrongPieceId: null,
    startedAt: null,
    elapsedMs: null,
    review: null,
  };
}

export function playSnapshot({ config, placed, mistakes, selected, focusSlot, wrongId, wrongPieceId, startedAt, elapsedMs, done, review }) {
  return {
    phase: done ? 'done' : review ? 'review' : 'play',
    config: {
      modeId: config.modeId,
      chartId: config.chartId,
      puzzleId: config.puzzle.id,
      sizeId: config.sizeId,
      shape: config.shape || 'jigsaw',
      seed: config.seed,
    },
    placed: [...placed],
    mistakes,
    selected: selected || null,
    focusSlot: focusSlot || null,
    wrongId,
    wrongPieceId,
    startedAt,
    elapsedMs: elapsedMs ?? null,
    review: review || null,
  };
}
