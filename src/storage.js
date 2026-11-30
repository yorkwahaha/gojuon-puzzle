const KEY = 'gojuon-puzzle-v1';

const defaults = {
  muted: false,
  bgmMuted: false,
  shape: 'jigsaw',
  levels: {},
  mistakes: {},
  closed: {},
};

let memoryCache = null;
let lastRaw;

function entries(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
}

function cloneState(state) {
  if (!state) return { ...defaults, levels: {}, mistakes: {}, closed: {} };
  return {
    ...state,
    levels: Object.fromEntries(
      Object.entries(state.levels || {}).map(([k, v]) => [k, { ...v }])
    ),
    mistakes: Object.fromEntries(
      Object.entries(state.mistakes || {}).map(([k, v]) => [k, { ...v }])
    ),
    closed: { ...(state.closed || {}) },
  };
}

function read() {
  try {
    const raw = localStorage.getItem(KEY);
    if (memoryCache && (raw === lastRaw || !raw)) return memoryCache;
    if (!raw) {
      memoryCache = cloneState(defaults);
      return memoryCache;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') return memoryCache || cloneState(defaults);
    lastRaw = raw;
    memoryCache = {
      muted: Boolean(parsed.muted),
      bgmMuted: Boolean(parsed.bgmMuted),
      shape: parsed.shape === 'rect' ? 'rect' : 'jigsaw',
      levels: Object.fromEntries(entries(parsed.levels).map(([id, times]) => [
        id, Object.fromEntries(entries(times).filter(([, ms]) => Number.isFinite(ms) && ms >= 0)),
      ])),
      mistakes: Object.fromEntries(entries(parsed.mistakes).filter(([, item]) =>
        typeof item?.id === 'string' && typeof item.kana === 'string'
          && typeof item.romaji === 'string' && Number.isSafeInteger(item.count) && item.count > 0
      )),
      closed: Object.fromEntries(entries(parsed.closed).filter(([, value]) => value === 1)),
    };
    return memoryCache;
  } catch {
    if (memoryCache) return memoryCache;
    memoryCache = cloneState(defaults);
    return memoryCache;
  }
}

function write(state) {
  memoryCache = cloneState(state);
  try {
    const raw = JSON.stringify(memoryCache);
    localStorage.setItem(KEY, raw);
    lastRaw = raw;
  } catch {
    // ignore quota or storage exceptions
  }
}

export function watchProgress(refresh) {
  const onStorage = event => {
    if (event.storageArea === localStorage && (event.key === KEY || event.key === null)) refresh();
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function loadPrefs() {
  return cloneState(read());
}

export function savePrefs(patch) {
  write({ ...read(), ...patch });
}

export function recordLevelBest(puzzleId, sizeId, ms) {
  const state = read();
  const levels = { ...state.levels };
  const current = { ...(levels[puzzleId] || {}) };
  const prev = current[sizeId];
  const isBest = prev == null || ms < prev;
  let dirty = isBest;
  if (isBest) {
    current[sizeId] = ms;
    levels[puzzleId] = current;
    state.levels = levels;
  }
  if (state.closed?.[puzzleId]) {
    const closed = { ...state.closed };
    delete closed[puzzleId];
    state.closed = closed;
    dirty = true;
  }
  if (dirty) write(state);
}

export function closePuzzle(puzzleId) {
  const state = read();
  if (state.closed?.[puzzleId]) return;
  write({ ...state, closed: { ...state.closed, [puzzleId]: 1 } });
}

export function getLevelRecords(puzzleId, levels = read().levels) {
  const times = levels[puzzleId] || {};
  return Object.entries(times)
    .map(([sizeId, ms]) => ({ sizeId, ms }))
    .sort((a, b) => a.ms - b.ms);
}

export function isPuzzleClear(levelTimes, puzzleId) {
  return Object.keys(levelTimes[puzzleId] || {}).length > 0;
}

export function recordMistakes(mistakes) {
  const state = read();
  const nextMistakes = { ...state.mistakes };
  mistakes.forEach(({ id, kana, romaji }) => {
    const previous = nextMistakes[id] || { id, kana, romaji, count: 0 };
    nextMistakes[id] = { ...previous, count: previous.count + 1 };
  });
  write({ ...state, mistakes: nextMistakes });
}

export function getWeakest(limit = 3, mistakes = read().mistakes) {
  return Object.values(mistakes)
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

export function formatTime(ms) {
  const total = Math.max(0, Math.floor(ms));
  const m = Math.floor(total / 60000);
  const s = Math.floor((total % 60000) / 1000);
  const cs = Math.floor((total % 1000) / 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}
