import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CHARTS, answerOf, chartCells, promptOf } from './kana.js';
import { MODE_BY_ID, speakSlotOnPlace } from './modes.js';
import { BOARD_SIZES, sizeCount } from './grid.js';
import {
  TAB_FRAC,
  faceBackground,
  fittedImage,
  makeJigsaw,
  pieceEdges,
  piecePath,
  seeded,
  shuffle,
} from './jigsaw.js';
import { playComplete, playPickup, playSnap, primeKana, setBgmMuted, speakKana, stopVoice } from './audio.js';
import { formatTime, loadPrefs, recordLevelBest, recordMistakes, savePrefs } from './storage.js';
import { playSnapshot } from './room.js';
import { choiceOptions, derange, topMissed, withoutHomophones } from './review.js';
import Fireworks from './Fireworks.jsx';
import ReviewDrill from './ReviewDrill.jsx';

function JigStroke({ d }) {
  return (
    <svg className="jig-stroke" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function PlayClock({ active, frozenMs, readMs }) {
  const readRef = useRef(readMs);
  readRef.current = readMs;
  const [ms, setMs] = useState(() => (frozenMs == null ? readMs() : frozenMs));
  useEffect(() => {
    if (frozenMs != null) {
      setMs(frozenMs);
      return undefined;
    }
    if (!active) return undefined;
    const tick = () => setMs(readRef.current());
    tick();
    const id = window.setInterval(tick, 80);
    return () => window.clearInterval(id);
  }, [active, frozenMs]);
  return <div className="timer" aria-live="off">{formatTime(ms)}</div>;
}

function SpeakerIcon({ off }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9h3.2L12 5.2v13.6L7.2 15H4V9z" fill="currentColor" />
      {off ? (
        <path d="M15.2 9.2 20 14m0-4.8-4.8 4.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      ) : (
        <path d="M15.4 9.2a4.2 4.2 0 0 1 0 5.6M17.8 7a7 7 0 0 1 0 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      )}
    </svg>
  );
}

export default function PlayBoard({
  config,
  onExit,
  spectate = false,
  liveState = null,
  restored = null,
  onLiveState,
  watching = false,
  offline = false,
  onCopyLink,
}) {
  const { modeId, chartId, puzzle, sizeId, seed, shape = 'jigsaw' } = config;
  const mode = MODE_BY_ID[modeId];
  const size = BOARD_SIZES.find((item) => item.id === sizeId) || BOARD_SIZES[0];
  const { cols, rows } = size;
  const need = sizeCount(size);

  const cells = useMemo(() => {
    const source = mode?.listen ? withoutHomophones(chartCells(chartId)) : chartCells(chartId);
    const pool = shuffle(source, seeded(seed));
    return pool.slice(0, Math.min(need, pool.length));
  }, [chartId, mode?.listen, need, seed]);

  const trayOrder = useMemo(
    () => shuffle(cells, seeded(seed + 91)),
    [cells, seed]
  );

  const jig = useMemo(() => makeJigsaw(cols, rows, seed), [cols, rows, seed]);
  const tabs = shape !== 'rect';

  const stageRef = useRef(null);
  const trackRef = useRef(null);
  const barRef = useRef(null);
  const panRef = useRef(null);
  const ignoreSlotClick = useRef(null);
  const ignoreSlotTimer = useRef(null);
  const dragPoint = useRef({ x: 0, y: 0 });
  const ghostRef = useRef(null);
  const hotSlotRef = useRef(null);
  const hitRaf = useRef(0);
  const hitPoint = useRef({ x: 0, y: 0 });
  const [failedVoice, setFailedVoice] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [hotSlotId, setHotSlotId] = useState(null);
  const resumeMs = restored?.elapsedMs ?? (restored?.startedAt ? Math.max(0, Date.now() - restored.startedAt) : 0);
  const startedAt = useRef(performance.now() - resumeMs);
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const [placed, setPlaced] = useState(() => new Set(cells.filter(item => restored?.placed?.includes(item.id)).map(item => item.id)));
  const [selected, setSelected] = useState(() => cells.find(item => item.id === restored?.selected) || null);
  const [focusSlot, setFocusSlot] = useState(() => cells.find(item => item.id === restored?.focusSlot) || null);
  const [mistakes, setMistakes] = useState(restored?.mistakes || 0);
  const [missCounts, setMissCounts] = useState(() => restored?.missCounts ?? restored?.review?.counts ?? {});
  const [wrongId, setWrongId] = useState(null);
  const [wrongPieceId, setWrongPieceId] = useState(null);
  const wrongTimer = useRef(null);
  const reviewTimer = useRef(null);
  const [reviewItems, setReviewItems] = useState(() => {
    const items = restored?.review?.keys.map(id => cells.find(item => item.id === id)).filter(Boolean);
    return items?.length ? items : null;
  });
  const settled = useRef(Boolean(reviewItems) || restored?.phase === 'done');
  const completionMs = useRef(settled.current ? resumeMs : null);
  const [matched, setMatched] = useState(() => (restored?.review?.matched || []).filter(id => reviewItems?.some(item => item.id === id)));
  const [reviewLeft, setReviewLeft] = useState(restored?.review?.wrong ? null : restored?.review?.leftId ?? null);
  const [reviewRight, setReviewRight] = useState(restored?.review?.wrong ? null : restored?.review?.rightId ?? null);
  const [choicePick, setChoicePick] = useState(restored?.review?.wrong ? null : restored?.review?.choicePick ?? null);
  const [reviewWrong, setReviewWrong] = useState(false);
  const [done, setDone] = useState(restored?.phase === 'done');
  const [imgSize, setImgSize] = useState(null);
  const [bgmOff, setBgmOff] = useState(() => loadPrefs().bgmMuted);
  const [showMenu, setShowMenu] = useState(false);
  const [trayScroll, setTrayScroll] = useState({ left: 0, span: 1, view: 1 });
  const galleryAt = useRef(0);
  const wallStartedAt = useRef(restored?.startedAt ?? Date.now());

  const placedView = spectate
    ? new Set(cells.filter((item) => liveState?.placed?.includes(item.id)).map((item) => item.id))
    : placed;
  const remaining = trayOrder.filter((cell) => !placedView.has(cell.id));
  const complete = placedView.size === cells.length && cells.length > 0;
  const selectedView = spectate ? cells.find((item) => item.id === liveState?.selected) || null : selected;
  const focusView = spectate ? cells.find((item) => item.id === liveState?.focusSlot) || null : focusSlot;
  const mistakesView = spectate ? liveState?.mistakes || 0 : mistakes;
  const wrongView = spectate ? liveState?.wrongId ?? null : wrongId;
  const wrongPieceView = spectate ? liveState?.wrongPieceId ?? null : wrongPieceId;
  const doneView = spectate ? liveState?.phase === 'done' : done;
  const reviewLive = spectate ? liveState?.review : null;
  const reviewItemsView = spectate
    ? (reviewLive?.keys || []).map((id) => cells.find((item) => item.id === id)).filter(Boolean)
    : reviewItems;
  const missCountsView = spectate ? reviewLive?.counts || {} : missCounts;
  const matchedView = spectate ? reviewLive?.matched || [] : matched;
  const reviewLeftView = spectate ? reviewLive?.leftId ?? null : reviewLeft;
  const reviewRightView = spectate ? reviewLive?.rightId ?? null : reviewRight;
  const choicePickView = spectate ? reviewLive?.choicePick ?? null : choicePick;
  const reviewWrongView = spectate ? Boolean(reviewLive?.wrong) : reviewWrong;
  const reviewing = Boolean(reviewItemsView?.length) && !doneView;

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const update = () => {
      const box = el.getBoundingClientRect();
      const style = window.getComputedStyle(el);
      const padX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      const padY = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      setStage({
        w: Math.max(box.width - padX, 1),
        h: Math.max(box.height - padY, 1),
      });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const cell = Math.min(stage.w / cols, stage.h / rows);
  const frame = { w: cell * cols, h: cell * rows };
  const tabFrac = tabs ? TAB_FRAC : 0;
  const fit = fittedImage(cols, rows, imgSize?.w, imgSize?.h);

  const slots = useMemo(() => {
    const total = cols * rows;
    return Array.from({ length: total }, (_, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      const edges = tabs ? pieceEdges(col, row, cols, rows, jig) : null;
      return {
        index,
        col,
        row,
        cell: cells[index] || null,
        path: piecePath(edges, tabs),
      };
    });
  }, [cells, cols, jig, rows, tabs]);

  const reviewKind = reviewItemsView?.length === 1 ? 'choice' : 'match';
  const reviewIds = (reviewItemsView || []).map((item) => item.id).join('|');
  const leftOrder = useMemo(
    () => reviewIds.split('|').filter(Boolean).map((id) => cells.find((item) => item.id === id)).filter(Boolean),
    [cells, reviewIds]
  );
  const rightOrder = useMemo(
    () => derange(leftOrder, seeded(seed + 404)),
    [leftOrder, seed]
  );
  const options = useMemo(
    () => (leftOrder.length === 1 ? choiceOptions(leftOrder[0], cells, seeded(seed + 505)) : []),
    [cells, leftOrder, seed]
  );

  function toggleBgm(event) {
    event?.stopPropagation();
    const next = !bgmOff;
    setBgmOff(next);
    setBgmMuted(next);
    savePrefs({ bgmMuted: next });
  }

  function onGalleryClick() {
    if (performance.now() - galleryAt.current < 450) return;
    setShowMenu(true);
  }

  useEffect(() => {
    const image = new Image();
    image.onload = () => setImgSize({ w: image.naturalWidth, h: image.naturalHeight });
    image.src = puzzle.url;
    return () => { image.onload = null; };
  }, [puzzle.url]);

  useEffect(() => () => {
    stopVoice();
    if (wrongTimer.current) window.clearTimeout(wrongTimer.current);
    if (reviewTimer.current) window.clearTimeout(reviewTimer.current);
    if (ignoreSlotTimer.current) window.clearTimeout(ignoreSlotTimer.current);
    if (hitRaf.current) window.cancelAnimationFrame(hitRaf.current);
    unbindPiecePointer(panRef.current);
    panRef.current = null;
  }, []);

  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const measure = () => {
      setTrayScroll({
        left: Math.max(0, Math.min(track.scrollLeft, track.scrollWidth - track.clientWidth)),
        span: Math.max(track.scrollWidth, 1),
        view: Math.max(track.clientWidth, 1),
      });
    };
    const wheel = (event) => {
      if (event.ctrlKey || track.scrollWidth <= track.clientWidth) return;
      event.preventDefault();
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? track.clientWidth : 1;
      track.scrollLeft += (event.deltaY + event.deltaX) * scale;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    track.addEventListener('scroll', measure, { passive: true });
    track.addEventListener('wheel', wheel, { passive: false });
    return () => {
      observer.disconnect();
      track.removeEventListener('scroll', measure);
      track.removeEventListener('wheel', wheel);
    };
  }, [remaining.length]);

  useEffect(() => {
    if (spectate || !complete || settled.current) return undefined;
    settled.current = true;
    const ms = performance.now() - startedAt.current;
    completionMs.current = ms;
    playComplete();
    const weak = topMissed(cells, missCounts);
    if (weak.length) {
      setReviewItems(weak);
      return undefined;
    }
    recordLevelBest(puzzle.id, sizeId, ms);
    setDone(true);
    galleryAt.current = performance.now();
    return undefined;
  }, [cells, complete, missCounts, puzzle.id, sizeId, spectate]);

  useEffect(() => {
    if (!onLiveState || spectate) return undefined;
    onLiveState(playSnapshot({
      config,
      placed,
      mistakes,
      missCounts,
      selected: selected?.id ?? null,
      focusSlot: focusSlot?.id ?? null,
      wrongId,
      wrongPieceId,
      startedAt: wallStartedAt.current,
      elapsedMs: completionMs.current ?? (performance.now() - startedAt.current),
      done,
      review: reviewItems
        ? {
          keys: reviewItems.map((item) => item.id),
          counts: missCounts,
          matched,
          leftId: reviewLeft,
          rightId: reviewRight,
          choicePick,
          wrong: reviewWrong,
        }
        : null,
    }));
    return undefined;
  }, [choicePick, complete, config, done, focusSlot, matched, missCounts, mistakes, onLiveState, placed, reviewItems, reviewLeft, reviewRight, reviewWrong, selected, spectate, wrongId, wrongPieceId]);

  async function speak(cellData) {
    const played = await speakKana(cellData.key);
    if (played !== null) setFailedVoice(played ? null : cellData);
    return played;
  }

  async function listenToSlot(item) {
    setFocusSlot(null);
    if (await speak(item)) setFocusSlot(item);
  }

  const voiceNotice = failedVoice && mode.listen && !doneView ? (
    <p className="voice-error" role="alert">無法播放讀音。 <button type="button" onClick={() => reviewing || spectate ? speak(failedVoice) : listenToSlot(failedVoice)}>重播</button></p>
  ) : null;

  function finishReview() {
    if (completionMs.current != null) {
      recordLevelBest(puzzle.id, sizeId, completionMs.current);
    }
    setDone(true);
    galleryAt.current = performance.now();
  }

  function flashReviewWrong() {
    setReviewWrong(true);
    if (reviewTimer.current) window.clearTimeout(reviewTimer.current);
    reviewTimer.current = window.setTimeout(() => {
      setReviewLeft(null);
      setReviewRight(null);
      setChoicePick(null);
      setReviewWrong(false);
      reviewTimer.current = null;
    }, 520);
  }

  function pickReviewPair(id, fromLeft) {
    if (spectate || reviewWrong) return;
    if (fromLeft) {
      const item = cells.find(cellData => cellData.id === id);
      if (item) speak(item);
    }
    const other = fromLeft ? reviewRight : reviewLeft;
    if (other === id) {
      setMatched(prev => prev.includes(id) ? prev : [...prev, id]);
      setReviewLeft(null);
      setReviewRight(null);
      return;
    }
    if (fromLeft) setReviewLeft(id);
    else setReviewRight(id);
    if (other) flashReviewWrong();
  }

  function pickReviewChoice(id) {
    if (spectate || reviewWrong || matched.length || !reviewItems?.[0]) return;
    setChoicePick(id);
    if (id === reviewItems[0].id) {
      setMatched([id]);
      setReviewWrong(false);
      return;
    }
    flashReviewWrong();
  }

  useEffect(() => {
    if (spectate || !reviewItems || done) return undefined;
    if (matched.length < reviewItems.length) return undefined;
    const id = window.setTimeout(finishReview, 560);
    return () => window.clearTimeout(id);
  }, [done, matched.length, reviewItems, spectate]);

  async function place(piece, slotCell) {
    if (!piece || !slotCell || placed.has(slotCell.id)) return;
    const correct = piece.id === slotCell.id;
    if (mode.listen && focusSlot?.id !== slotCell.id) {
      if (!await speak(slotCell)) return;
    } else if (speakSlotOnPlace(correct, mode)) {
      void speak(slotCell);
    }
    if (correct) {
      playSnap();
      setPlaced((prev) => {
        const next = new Set(prev);
        next.add(slotCell.id);
        return next;
      });
      setSelected(null);
      setFocusSlot(null);
      return;
    }
    setMistakes((value) => value + 1);
    setMissCounts((prev) => ({ ...prev, [slotCell.id]: (prev[slotCell.id] || 0) + 1 }));
    recordMistakes([{ id: slotCell.id, kana: slotCell.hira, romaji: slotCell.romaji }]);
    setSelected(null);
    setFocusSlot(null);
    setWrongId(slotCell.id);
    setWrongPieceId(piece.id);
    if (wrongTimer.current) window.clearTimeout(wrongTimer.current);
    wrongTimer.current = window.setTimeout(() => {
      setWrongId((current) => (current === slotCell.id ? null : current));
      setWrongPieceId((current) => (current === piece.id ? null : current));
      wrongTimer.current = null;
    }, 520);
  }

  function armSlotClickGuard(slotId) {
    ignoreSlotClick.current = slotId;
    if (ignoreSlotTimer.current) window.clearTimeout(ignoreSlotTimer.current);
    ignoreSlotTimer.current = window.setTimeout(() => {
      ignoreSlotClick.current = null;
      ignoreSlotTimer.current = null;
    }, 400);
  }

  function onSlotClick(event, slot) {
    if (spectate) return;
    if (event.detail > 0 && slot.cell && ignoreSlotClick.current === slot.cell.id) {
      ignoreSlotClick.current = null;
      if (ignoreSlotTimer.current) {
        window.clearTimeout(ignoreSlotTimer.current);
        ignoreSlotTimer.current = null;
      }
      return;
    }
    if (!slot.cell || placed.has(slot.cell.id)) return;
    if (selected) {
      place(selected, slot.cell);
      return;
    }
    if (mode.listen) {
      void listenToSlot(slot.cell);
    } else {
      setFocusSlot(slot.cell);
    }
  }

  function slotIdAt(x, y) {
    const hits = document.elementsFromPoint(x, y);
    for (const node of hits) {
      const slot = node.closest?.('.slot');
      if (slot?.dataset.slotId && !slot.disabled && !slot.classList.contains('is-placed')) {
        return slot.dataset.slotId;
      }
    }
    const board = stageRef.current?.querySelector('.board-frame');
    const bounds = board?.getBoundingClientRect();
    if (!bounds || x < bounds.left || y < bounds.top || x > bounds.right || y > bounds.bottom) return null;
    const slots = board.querySelectorAll('.slot:not(:disabled)');
    for (const slot of slots) {
      if (!slot.dataset.slotId || slot.classList.contains('is-placed')) continue;
      const box = slot.getBoundingClientRect();
      if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
        return slot.dataset.slotId;
      }
    }
    return null;
  }

  function unbindPiecePointer(pan) {
    if (!pan) return;
    if (pan.move) window.removeEventListener('pointermove', pan.move, { capture: true });
    if (!pan.up) return;
    window.removeEventListener('pointerup', pan.up, { capture: true });
    window.removeEventListener('pointercancel', pan.up, { capture: true });
  }

  function placeGhost(x, y) {
    dragPoint.current = { x, y };
    const node = ghostRef.current;
    if (!node) return;
    node.style.setProperty('--x', `${x}px`);
    node.style.setProperty('--y', `${y}px`);
  }

  function queueHotSlot(x, y) {
    hitPoint.current = { x, y };
    if (hitRaf.current) return;
    hitRaf.current = window.requestAnimationFrame(() => {
      hitRaf.current = 0;
      const nextHot = slotIdAt(hitPoint.current.x, hitPoint.current.y);
      if (nextHot === hotSlotRef.current) return;
      hotSlotRef.current = nextHot;
      setHotSlotId(nextHot);
    });
  }

  function beginPieceDrag(pan, point) {
    pan.type = 'piece';
    placeGhost(point.clientX, point.clientY);
    playPickup();
    primeKana(pan.cell.key);
    setSelected(pan.cell);
    setDragging(pan.cell);
  }

  function onPiecePointerDown(event, cellData) {
    if (spectate || panRef.current || event.button !== 0) return;
    event.stopPropagation();
    const track = trackRef.current;
    const pan = {
      type: 'pending',
      pointerId: event.pointerId,
      cell: cellData,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      previousSelection: selected,
      focusSlot,
      scroll: track?.scrollLeft || 0,
    };
    pan.move = (next) => onPiecePointerMove(next);
    pan.up = (next) => onPiecePointerUp(next);
    panRef.current = pan;
    window.addEventListener('pointermove', pan.move, { capture: true, passive: false });
    window.addEventListener('pointerup', pan.up, { capture: true });
    window.addEventListener('pointercancel', pan.up, { capture: true });
    if (event.pointerType !== 'mouse') return;
    event.preventDefault();
    beginPieceDrag(pan, event);
  }

  function onPieceClick(event, cellData) {
    if (spectate || event.detail !== 0) return;
    playPickup();
    primeKana(cellData.key);
    if (focusSlot) place(cellData, focusSlot);
    else setSelected((current) => current?.id === cellData.id ? null : cellData);
  }

  function onPiecePointerMove(event) {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    if (pan.type !== 'piece' && pan.type !== 'pending' && pan.type !== 'tray') return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    if (pan.type === 'pending') {
      if (Math.hypot(dx, dy) < 8) return;
      const track = trackRef.current;
      const overflow = Boolean(track && track.scrollWidth > track.clientWidth + 2);
      event.preventDefault();
      if (overflow && Math.abs(dx) > Math.abs(dy)) {
        pan.type = 'tray';
      } else {
        beginPieceDrag(pan, event);
      }
    }
    if (pan.type === 'tray') {
      event.preventDefault();
      const track = trackRef.current;
      if (track) track.scrollLeft = pan.scroll - dx;
      return;
    }
    if (pan.type !== 'piece') return;
    event.preventDefault();
    if (Math.hypot(dx, dy) > 4) pan.moved = true;
    placeGhost(event.clientX, event.clientY);
    queueHotSlot(event.clientX, event.clientY);
  }

  function onPiecePointerUp(event) {
    const pan = panRef.current;
    if (!pan || pan.pointerId !== event.pointerId) return;
    if (pan.type !== 'piece' && pan.type !== 'pending' && pan.type !== 'tray') return;
    unbindPiecePointer(pan);
    panRef.current = null;
    if (hitRaf.current) {
      window.cancelAnimationFrame(hitRaf.current);
      hitRaf.current = 0;
    }
    hotSlotRef.current = null;
    setDragging(null);
    setHotSlotId(null);
    if (pan.type === 'tray') return;
    if (event.type === 'pointercancel') {
      setSelected(pan.previousSelection);
      return;
    }
    if (pan.type === 'pending') {
      playPickup();
      primeKana(pan.cell.key);
    }
    const id = slotIdAt(event.clientX, event.clientY);
    const slotCell = cells.find((item) => item.id === id);
    if (slotCell) {
      place(pan.cell, slotCell);
      armSlotClickGuard(slotCell.id);
      return;
    }
    if (!pan.moved && pan.focusSlot) {
      place(pan.cell, pan.focusSlot);
      armSlotClickGuard(pan.focusSlot.id);
      return;
    }
    if (!pan.moved && pan.previousSelection?.id === pan.cell.id) setSelected(null);
    else setSelected(pan.cell);
  }

  function scrollTray(dir) {
    trackRef.current?.scrollBy({ left: dir * Math.min(320, stage.w * 0.4), behavior: 'smooth' });
  }

  function scrollFromBarX(clientX) {
    const bar = barRef.current;
    const track = trackRef.current;
    if (!bar || !track) return;
    const box = bar.getBoundingClientRect();
    const maxScroll = track.scrollWidth - track.clientWidth;
    if (maxScroll <= 0) return;
    const thumbW = Math.max(48, (track.clientWidth / track.scrollWidth) * box.width);
    const maxX = Math.max(1, box.width - thumbW);
    const x = Math.min(maxX, Math.max(0, clientX - box.left - thumbW / 2));
    track.scrollLeft = (x / maxX) * maxScroll;
  }

  function onBarPointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    scrollFromBarX(event.clientX);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // pointer may already have ended
    }
  }

  function onBarPointerMove(event) {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
    event.preventDefault();
    scrollFromBarX(event.clientX);
  }

  function onTrackPointerDown(event) {
    if (event.target.closest('.chip') || panRef.current || event.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    const pan = {
      type: 'pan',
      pointerId: event.pointerId,
      x: event.clientX,
      scroll: track.scrollLeft,
    };
    pan.up = (next) => {
      if (panRef.current !== pan || next.pointerId !== pan.pointerId) return;
      unbindPiecePointer(pan);
      panRef.current = null;
    };
    panRef.current = pan;
    window.addEventListener('pointerup', pan.up, { capture: true });
    window.addEventListener('pointercancel', pan.up, { capture: true });
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // pointer may already have ended
    }
  }

  function onTrackPointerMove(event) {
    const pan = panRef.current;
    const track = trackRef.current;
    if (!pan || pan.type !== 'pan' || pan.pointerId !== event.pointerId || !track) return;
    track.scrollLeft = pan.scroll - (event.clientX - pan.x);
  }

  function onTrackPointerUp(event) {
    const pan = panRef.current;
    if (!pan || pan.type !== 'pan' || pan.pointerId !== event.pointerId) return;
    pan.up?.(event);
  }

  const slotById = useMemo(() => new Map(slots.filter((slot) => slot.cell).map((slot) => [slot.cell.id, slot])), [slots]);
  const draggingSlot = dragging ? slotById.get(dragging.id) : null;
  const fontScale = mode.answer === 'roma' || mode.prompt === 'roma'
    ? Math.max(11, Math.min(cell * 0.28, 22))
    : Math.max(14, Math.min(cell * 0.38, 32));
  const trayOverflow = trayScroll.span > trayScroll.view + 2;
  const thumbWidthPct = Math.min(100, Math.max((48 / Math.max(trayScroll.view, 1)) * 100, (trayScroll.view / trayScroll.span) * 100));
  const thumbTravel = 100 - thumbWidthPct;
  const thumbLeftPct = trayOverflow
    ? (trayScroll.left / (trayScroll.span - trayScroll.view)) * thumbTravel
    : 0;

  return (
    <section className={`play${spectate ? ' is-spectate' : ''}${tabs ? '' : ' is-rect'}`}>
      <svg className="clip-defs" aria-hidden="true">
        <defs>
          {slots.map((slot) => (
            <clipPath key={slot.index} id={`jig-${slot.index}`} clipPathUnits="objectBoundingBox">
              <path d={slot.path} />
            </clipPath>
          ))}
        </defs>
      </svg>

      {reviewing ? null : voiceNotice}
      <header className="hud" {...(!spectate && (reviewing || doneView) ? {inert: ''} : {})}>
        {spectate ? null : (
          <button className="ghost-btn" type="button" onClick={onExit}>離開</button>
        )}
        {spectate && onCopyLink ? (
          <button className="ghost-btn" type="button" onClick={onCopyLink}>複製學生連結</button>
        ) : null}
        {spectate || watching ? (
          <span className="watch-seal" aria-label={spectate ? '觀戰中' : '教室已連線'}>{spectate ? '觀' : '連'}</span>
        ) : null}
        {spectate ? null : (
          <button
            className={`icon-btn${bgmOff ? ' is-off' : ''}`}
            type="button"
            onClick={toggleBgm}
            aria-label={bgmOff ? '開啟配樂' : '關閉配樂'}
            title={bgmOff ? '開啟配樂' : '關閉配樂'}
          >
            <SpeakerIcon off={bgmOff} />
          </button>
        )}
        <div className="hud-title">
          <strong>{spectate ? '觀戰中' : `${mode.title}${tabs ? '' : ' · 進階'}`}</strong>
          <span>{CHARTS[chartId].name} · {size.label} · {puzzle.name}</span>
        </div>
        <div className="hud-stats">
          <PlayClock
            active={!doneView && !reviewing}
            frozenMs={doneView || reviewing
              ? (spectate
                ? (liveState?.elapsedMs ?? (liveState?.startedAt ? Math.max(0, Date.now() - liveState.startedAt) : 0))
                : (completionMs.current ?? 0))
              : null}
            readMs={() => (
              spectate
                ? (liveState?.elapsedMs != null
                  ? liveState.elapsedMs + Math.max(0, performance.now() - liveState.receivedAt)
                  : liveState?.startedAt ? Math.max(0, Date.now() - liveState.startedAt) : 0)
                : (performance.now() - startedAt.current)
            )}
          />
          <div className="hud-meter" aria-live="polite">
            <b>{placedView.size}</b>
            <small>/{cells.length}{mistakesView ? ` · 誤 ${mistakesView}` : ''}</small>
          </div>
        </div>
      </header>

      <div className="stage" ref={stageRef} {...(reviewing || doneView ? { inert: '' } : {})}>
        <div
          className="board-frame"
          style={{
            width: frame.w,
            height: frame.h,
            '--cols': cols,
            '--rows': rows,
          }}
        >
          {slots.map((slot) => {
            const isFiller = !slot.cell;
            const isPlaced = isFiller || (slot.cell && placedView.has(slot.cell.id));
            const isFocus = slot.cell && (focusView?.id === slot.cell.id || (!spectate && hotSlotId === slot.cell.id));
            const isWrong = slot.cell && wrongView === slot.cell.id;
            return (
              <button
                key={slot.index}
                type="button"
                disabled={isPlaced || spectate}
                data-slot-id={slot.cell?.id || ''}
                className={[
                  'slot',
                  isPlaced ? 'is-placed' : '',
                  isFocus ? 'is-focus' : '',
                  isWrong ? 'is-wrong' : '',
                ].filter(Boolean).join(' ')}
                style={{
                  zIndex: doneView ? 1 : (isPlaced ? 24 : 2) + slot.row + slot.col,
                  fontSize: fontScale,
                }}
                onClick={(event) => onSlotClick(event, slot)}
                aria-label={
                  isFiller
                    ? '補齊畫面的空格'
                    : isPlaced
                      ? '已揭開'
                      : mode.listen
                        ? `第 ${slot.row + 1} 列第 ${slot.col + 1} 格，點擊聽發音`
                        : `底盤 ${promptOf(slot.cell, mode)}`
                }
              >
                <span
                  className="slot-face"
                  style={{
                    clipPath: `url(#jig-${slot.index})`,
                    backgroundImage: isPlaced ? `url(${puzzle.url})` : undefined,
                    ...faceBackground(slot.col, slot.row, cell, fit, tabFrac),
                  }}
                >
                  {isPlaced ? null : (
                    <span className="slot-glyph" lang={mode.listen || mode.prompt === 'roma' ? undefined : 'ja'}>
                      {promptOf(slot.cell, mode)}
                    </span>
                  )}
                </span>
                {isPlaced ? null : <JigStroke d={slot.path} />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="conveyor" {...(reviewing || doneView ? { inert: '' } : {})}>
        <button className="conveyor-arrow" type="button" onClick={() => scrollTray(-1)} aria-label="向左看更多碎片">‹</button>
        <div className="conveyor-main">
          <div
            className="conveyor-track"
            id="conveyor-track"
            ref={trackRef}
            onPointerDown={onTrackPointerDown}
            onPointerMove={onTrackPointerMove}
            onPointerUp={onTrackPointerUp}
            onPointerCancel={onTrackPointerUp}
          >
            {remaining.map((cellData) => {
              const slot = slotById.get(cellData.id);
              const isLifted = dragging?.id === cellData.id;
              return (
                <button
                  key={cellData.id}
                  type="button"
                  disabled={spectate}
                  className={[
                    'chip',
                    selectedView?.id === cellData.id ? 'is-selected' : '',
                    wrongPieceView === cellData.id ? 'is-wrong' : '',
                    mode.answer === 'roma' ? 'is-roma' : '',
                    isLifted ? 'is-dragging' : '',
                  ].filter(Boolean).join(' ')}
                  onPointerDown={(event) => onPiecePointerDown(event, cellData)}
                  onClick={(event) => onPieceClick(event, cellData)}
                  draggable={false}
                  aria-pressed={selectedView?.id === cellData.id}
                  aria-label={`碎片 ${answerOf(cellData, mode)}`}
                >
                  <span className="chip-hit" aria-hidden="true" />
                  <span
                    className="chip-face"
                    style={{ clipPath: slot ? `url(#jig-${slot.index})` : undefined }}
                  >
                    <span className="slot-glyph" lang={mode.answer === 'roma' ? undefined : 'ja'}>
                      {answerOf(cellData, mode)}
                    </span>
                  </span>
                  {slot ? <JigStroke d={slot.path} /> : null}
                </button>
              );
            })}
          </div>
          <div
            className={`conveyor-bar${trayOverflow ? '' : ' is-full'}`}
            ref={barRef}
            role="scrollbar"
            aria-label="滑動查看更多碎片"
            aria-orientation="horizontal"
            aria-controls="conveyor-track"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(trayOverflow ? (trayScroll.left / (trayScroll.span - trayScroll.view)) * 100 : 0)}
            aria-disabled={!trayOverflow}
            tabIndex={trayOverflow ? 0 : -1}
            onKeyDown={trayOverflow ? (event) => {
              const track = trackRef.current;
              if (!track) return;
              const step = Math.max(48, track.clientWidth * 0.2);
              if (event.key === 'ArrowLeft') track.scrollLeft -= step;
              else if (event.key === 'ArrowRight') track.scrollLeft += step;
              else if (event.key === 'Home') track.scrollLeft = 0;
              else if (event.key === 'End') track.scrollLeft = track.scrollWidth;
              else return;
              event.preventDefault();
            } : undefined}
            onPointerDown={trayOverflow ? onBarPointerDown : undefined}
            onPointerMove={trayOverflow ? onBarPointerMove : undefined}
          >
            <i className="conveyor-bar-thumb" style={{ width: `${thumbWidthPct}%`, left: `${thumbLeftPct}%` }} />
          </div>
        </div>
        <button className="conveyor-arrow" type="button" onClick={() => scrollTray(1)} aria-label="向右看更多碎片">›</button>
      </div>

      {dragging ? (
        <div
          ref={ghostRef}
          className={`drag-ghost${mode.answer === 'roma' ? ' is-roma' : ''}`}
          style={{ '--x': `${dragPoint.current.x}px`, '--y': `${dragPoint.current.y}px` }}
        >
          <span
            className="chip-face"
            style={{ clipPath: draggingSlot ? `url(#jig-${draggingSlot.index})` : undefined }}
          >
            <span className="slot-glyph" lang={mode.answer === 'roma' ? undefined : 'ja'}>
              {answerOf(dragging, mode)}
            </span>
          </span>
          {draggingSlot ? <JigStroke d={draggingSlot.path} /> : null}
        </div>
      ) : null}

      {reviewing ? (
        <ReviewDrill
          items={reviewItemsView}
          counts={missCountsView}
          mode={mode}
          kind={reviewKind}
          leftOrder={leftOrder}
          rightOrder={rightOrder}
          options={options}
          matched={matchedView}
          leftId={reviewLeftView}
          rightId={reviewRightView}
          choicePick={choicePickView}
          wrong={reviewWrongView}
          spectate={spectate}
          voiceNotice={voiceNotice}
          offline={offline}
          onExit={onExit}
          onSpeak={speak}
          onPickLeft={id => pickReviewPair(id, true)}
          onPickRight={id => pickReviewPair(id, false)}
          onPickChoice={pickReviewChoice}
        />
      ) : null}

      {doneView ? (
        <div className="gallery" onClick={spectate ? undefined : onGalleryClick} role="presentation">
          <img className="gallery-photo" src={puzzle.url} alt={puzzle.name} />
          {spectate ? null : <Fireworks />}
          {showMenu || spectate ? (
            <div className="gallery-card" onClick={(event) => event.stopPropagation()}>
              <p className="stamp">完</p>
              <h2>整張圖揭開了</h2>
              <p>{formatTime(spectate ? (liveState?.elapsedMs ?? 0) : (completionMs.current ?? 0))} · {puzzle.name} · {size.label} · 誤放 {mistakesView} 次</p>
              {spectate ? null : (
                <button className="start-btn" type="button" onClick={onExit}>回主頁</button>
              )}
            </div>
          ) : (
            <button
              className="gallery-hint"
              type="button"
              autoFocus
              onClick={(event) => {
                event.stopPropagation();
                setShowMenu(true);
              }}
            >
              點擊畫面繼續
            </button>
          )}
          {spectate ? null : (
            <button
              className={`icon-btn gallery-bgm${bgmOff ? ' is-off' : ''}`}
              type="button"
              onClick={toggleBgm}
              aria-label={bgmOff ? '開啟配樂' : '關閉配樂'}
            >
              <SpeakerIcon off={bgmOff} />
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
