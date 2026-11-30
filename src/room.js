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
  const env = import.meta.env?.VITE_CLASSROOM_API;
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

export function readTeacherSession(code) {
  try {
    const saved = (code && sessionStorage.getItem(`${TEACHER_KEY}:${code}`)) || sessionStorage.getItem(TEACHER_KEY);
    const parsed = JSON.parse(saved || 'null');
    if (parsed && (!code || parsed.code === code) && typeof parsed.code === 'string' && CODE_RE.test(parsed.code)
        && typeof parsed.teacherToken === 'string' && TOKEN_RE.test(parsed.teacherToken)) return parsed;
  } catch {
    // ignore
  }
  return null;
}

function writeTeacherSession(session) {
  try {
    const previous = readTeacherSession();
    if (previous) sessionStorage.setItem(`${TEACHER_KEY}:${previous.code}`, JSON.stringify(previous));
    const value = JSON.stringify(session);
    sessionStorage.setItem(`${TEACHER_KEY}:${session.code}`, value);
    sessionStorage.setItem(TEACHER_KEY, value);
  } catch {
    // ignore
  }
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
  try {
    sessionStorage.removeItem(`${TEACHER_KEY}:${code}`);
    if (readTeacherSession()?.code === code) sessionStorage.removeItem(TEACHER_KEY);
  } catch {
    // Ending the server session succeeds even if storage is unavailable.
  }
}

function pendingBoard(draft) {
  const snapshot = draft.snapshot;
  if (snapshot.phase !== 'play' || snapshot.elapsedMs == null) return snapshot;
  return {...snapshot, elapsedMs: snapshot.elapsedMs + Math.max(0, Date.now() - draft.savedAt)};
}

// One writer per loaded student page. A refresh claims the seat before it publishes anything.
export function createStudentSync(room, invite, onReady, onStatus) {
  const path = `/rooms/${room}`;
  const writer = Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
  let token = readStudentToken(room, invite);
  let expectedWriter;
  let ready = false;
  let busy = false;
  let stopped = false;
  let revision = -1;
  let pending = null;

  const draftKey = () => `${STUDENT_KEY}:draft:${room}:${token}`;
  function publish(snapshot) {
    if (!ready || stopped) return;
    revision += 1;
    pending = {writer, revision, snapshot, savedAt: Date.now()};
    try {
      sessionStorage.setItem(draftKey(), JSON.stringify(pending));
    } catch {
      // The server's last acknowledged board remains available if browser storage is full.
    }
    return tick();
  }

  async function request(action, method, body) {
    const result = await api(path + action, {method, token, body});
    if (!result.ok || !result.data) throw new Error(result.data?.error || 'offline');
    return result.data;
  }

  async function restore() {
    if (!token) {
      token = await joinRoom(room, invite);
      expectedWriter = null;
    } else if (expectedWriter === undefined) {
      expectedWriter = (await request('/resume', 'GET')).writer;
    }
    let draft;
    try {
      const cached = JSON.parse(sessionStorage.getItem(draftKey()));
      if (cached?.snapshot && cached.writer === expectedWriter
          && Number.isSafeInteger(cached.revision) && Number.isFinite(cached.savedAt)) {
        draft = {...pendingBoard(cached), writer: cached.writer, revision: cached.revision};
      }
    } catch {
      // A missing or damaged local draft falls back to the authenticated server snapshot.
    }
    const data = await request('/resume', 'POST', {writer, expectedWriter, draft});
    revision = data.revision;
    ready = true;
    onReady({lesson: data.lesson, snapshot: data.snapshot});
  }

  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      if (!pending) {
        if (ready) await request('/snapshot', 'PUT', {writer, heartbeat: true});
        else await restore();
        onStatus('');
      }
      while (pending) {
        const sending = pending;
        await request('/snapshot', 'PUT', {...pendingBoard(sending), writer, revision: sending.revision});
        if (sending === pending) pending = null;
        onStatus('');
      }
    } catch (error) {
      const reason = error.message === 'stale_snapshot' ? 'superseded' : error.message;
      if (reason === 'unauthorized') {
        clearStudentToken(room, invite);
        token = '';
        expectedWriter = undefined;
        pending = null;
        ready = false;
        onReady(null);
      }
      stopped = ['ended', 'not_found', 'invalid_invite', 'superseded'].includes(reason);
      onStatus(stopped || reason === 'occupied' ? reason : 'offline');
    } finally {
      busy = false;
    }
  }
  return {tick, publish};
}

function mapTeacherRoom(data) {
  return {
    phase: data?.studentJoined ? 'lobby' : 'empty',
    ...data?.snapshot,
    receivedAt: performance.now(),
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

export function playSnapshot({ config, placed, mistakes, missCounts, selected, focusSlot, wrongId, wrongPieceId, startedAt, elapsedMs, done, review }) {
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
    missCounts,
    selected: selected || null,
    focusSlot: focusSlot || null,
    wrongId,
    wrongPieceId,
    startedAt,
    elapsedMs: elapsedMs ?? null,
    review: review || null,
  };
}
