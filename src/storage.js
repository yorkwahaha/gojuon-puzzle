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
    if (!raw) {
      if (memoryCache) return memoryCache;
      memoryCache = cloneState(defaults);
      return memoryCache;
    }
    const parsed = JSON.parse(raw);
    memoryCache = {
      muted: Boolean(parsed.muted),
      bgmMuted: Boolean(parsed.bgmMuted),
      shape: parsed.shape === 'rect' ? 'rect' : 'jigsaw',
      levels: parsed.levels && typeof parsed.levels === 'object'
        ? Object.fromEntries(Object.entries(parsed.levels).map(([k, v]) => [k, { ...v }]))
        : {},
      mistakes: parsed.mistakes && typeof parsed.mistakes === 'object'
        ? Object.fromEntries(Object.entries(parsed.mistakes).map(([k, v]) => [k, { ...v }]))
        : {},
      closed: parsed.closed && typeof parsed.closed === 'object' ? { ...parsed.closed } : {},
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
    localStorage.setItem(KEY, JSON.stringify(memoryCache));
  } catch {
    // ignore quota or storage exceptions
  }
}

export function loadPrefs() {
  return cloneState(read());
}

export function savePrefs(patch) {
  const next = { ...read(), ...patch };
  write(next);
  return next;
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
  return { isBest, best: isBest ? ms : prev };
}

export function closePuzzle(puzzleId) {
  const state = read();
  if (state.closed?.[puzzleId]) return;
  write({ ...state, closed: { ...state.closed, [puzzleId]: 1 } });
}

export function getLevelRecords(puzzleId) {
  const times = read().levels[puzzleId] || {};
  return Object.entries(times)
    .map(([sizeId, ms]) => ({ sizeId, ms }))
    .sort((a, b) => a.ms - b.ms);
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

export function getWeakest(limit = 3) {
  return Object.values(read().mistakes)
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
