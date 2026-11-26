import { useEffect, useMemo, useRef, useState } from 'react';
import PlayBoard from './PlayBoard.jsx';
import LessonSetup from './LessonSetup.jsx';
import { fittedSize } from './lesson.js';
import { CHARTS } from './kana.js';
import { BOARD_SIZES } from './grid.js';
import { MODE_BY_ID, SHAPE_CHOICES, modeIdOf } from './modes.js';
import { puzzleById } from './puzzleImages.js';
import {
  createRoom,
  endRoom,
  parseLesson,
  parseRoomFromUrl,
  readTeacherSession,
  studentLink,
  subscribeRoom,
} from './room.js';

function setTeacherUrl(room) {
  const url = new URL(window.location.href);
  url.hash = '';
  url.search = '';
  if (room) url.searchParams.set('room', room);
  window.history.replaceState({}, '', url);
}

function EndClassControls({ pending, onEnd }) {
  const [armed, setArmed] = useState(false);
  if (!armed) {
    return (
      <button className="pref" type="button" onClick={() => setArmed(true)}>
        結束這堂課
      </button>
    );
  }
  return (
    <div className="end-confirm">
      <p>學生畫面會在下次同步時鎖定。</p>
      <button className="start-btn" type="button" onClick={onEnd} disabled={pending}>確定結束</button>
      <button className="pref" type="button" onClick={() => setArmed(false)} disabled={pending}>取消</button>
    </div>
  );
}

export default function TeacherDesk() {
  const [session, setSession] = useState(() => {
    const { room } = parseRoomFromUrl();
    const stored = readTeacherSession();
    return stored && (!room || stored.code === room) ? stored : null;
  });
  const [bootLesson] = useState(() => session?.lesson || parseLesson());
  const bootMode = bootLesson ? bootLesson.modeId.split('-') : [];
  const [boardId, setBoardId] = useState(bootMode[0] || 'kata');
  const [pieceId, setPieceId] = useState(bootMode[1] || 'hira');
  const [chartId, setChartId] = useState(bootLesson?.chartId || 'seion');
  const [sizeId, setSizeId] = useState(() => fittedSize(
    bootLesson?.chartId || 'seion',
    (bootMode[0] || 'kata') === 'listen',
    bootLesson?.sizeId || '8x4',
  ));
  const [shape, setShape] = useState(bootLesson?.shape || 'jigsaw');
  const [puzzleId, setPuzzleId] = useState(() => puzzleById(bootLesson?.puzzleId).id);
  const [live, setLive] = useState(null);
  const [copied, setCopied] = useState(false);
  const [roomError, setRoomError] = useState('');
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const room = session?.code;
  const copyTimer = useRef(null);
  const lesson = useMemo(() => ({
    modeId: modeIdOf(boardId, pieceId),
    chartId,
    puzzleId: puzzleId.split('/').pop(),
    sizeId,
    shape,
  }), [boardId, pieceId, chartId, puzzleId, sizeId, shape]);
  const assigned = session?.lesson;
  const livePuzzle = live?.config && puzzleById(live.config.puzzleId);
  const liveModeId = live?.config?.modeId;
  const liveMode = Object.hasOwn(MODE_BY_ID, liveModeId) ? MODE_BY_ID[liveModeId] : null;
  const liveSize = BOARD_SIZES.find((item) => item.id === live?.config?.sizeId);
  const liveShape = SHAPE_CHOICES.find((item) => item.id === (live?.config?.shape || 'jigsaw'));
  const studentOnline = live?.studentConnected;
  const canInvite = Boolean(session?.inviteToken && !live?.ended
    && live?.error !== 'not_found' && live?.error !== 'unauthorized');

  useEffect(() => () => {
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
  }, []);

  useEffect(() => {
    if (!session) return undefined;
    setTeacherUrl(session.code);
    return subscribeRoom(session, (next) => setLive((current) => current?.ended ? current : next));
  }, [session]);

  function pickChart(id) {
    setChartId(id);
    setSizeId((current) => fittedSize(id, boardId === 'listen', current));
  }

  function pickBoard(id) {
    if (id === pieceId) return;
    setBoardId(id);
    setSizeId((current) => fittedSize(chartId, id === 'listen', current));
  }

  function pickPiece(id) {
    if (id === boardId) return;
    setPieceId(id);
  }

  async function copyStudentLink() {
    if (!canInvite) return;
    const student = studentLink(session);
    try {
      await navigator.clipboard.writeText(student);
    } catch {
      window.prompt('複製學生連結', student);
      return;
    }
    setCopied(true);
    if (copyTimer.current) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
  }

  async function openRoom() {
    if (pending) return;
    setPending(true);
    setRoomError('');
    try {
      const next = await createRoom(lesson);
      setLive(null);
      setCopied(false);
      setSession(next);
      setEditing(false);
    } catch {
      setRoomError('教室沒有開成，請確認網路後再試一次。');
    } finally {
      setPending(false);
    }
  }

  async function confirmEnd() {
    if (!session || pending) return;
    setPending(true);
    setRoomError('');
    try {
      await endRoom(session);
      setLive((current) => ({ ...current, ended: true }));
    } catch {
      setRoomError('結束失敗，請再試一次。');
    } finally {
      setPending(false);
    }
  }

  function startFresh() {
    setRoomError('');
    setEditing(true);
  }

  if (session && !editing && (live?.phase === 'play' || live?.phase === 'review' || live?.phase === 'done')
      && live?.config?.seed != null && liveMode && Object.hasOwn(CHARTS, live.config.chartId) && !live.ended) {
    return (
      <div className="app is-play">
        <div className="grain" />
        {live?.error === 'offline'
          ? <p className="watch-offline">教室轉送連不上</p>
          : !studentOnline
            ? <p className="watch-offline">學生暫時離線</p>
            : null}
        <PlayBoard
          key={JSON.stringify(live.config)}
          config={{
            modeId: live.config.modeId,
            chartId: live.config.chartId,
            puzzle: livePuzzle,
            sizeId: live.config.sizeId,
            shape: live.config.shape || 'jigsaw',
            seed: live.config.seed,
          }}
          spectate
          liveState={live}
          onCopyLink={canInvite ? copyStudentLink : undefined}
        />
        <div className="teacher-end-bar">
          {roomError ? <p className="watch-error" role="alert">{roomError}</p> : null}
          <EndClassControls pending={pending} onEnd={confirmEnd} />
        </div>
      </div>
    );
  }

  if (session && !editing) {
    const waiting = !live || live.phase === 'empty' || !live.phase;
    const inLobby = live?.phase === 'lobby' && !live?.ended;
    const ended = Boolean(live?.ended);
    const unavailable = live?.error === 'not_found' || live?.error === 'unauthorized';
    return (
      <div className="app is-home">
        <div className="grain" />
        <main className="home watch-desk">
          <section className="home-panel watch-panel">
            <p className="kicker">一對一教室</p>
            <h1>教室 {room}</h1>
            <p className="home-mode">
              {ended
                ? '這堂課已結束。學生畫面會在下次同步時鎖定。'
                : live?.error === 'offline'
                  ? '教室轉送連不上，請檢查網路。'
                  : live?.error === 'unauthorized'
                    ? '老師授權已失效，請新開一間教室。'
                  : live?.error === 'not_found'
                    ? '教室已過期，請重新開一間。'
                    : waiting
                      ? '等待學生開啟邀請連結。'
                      : studentOnline
                        ? '學生已進來，還沒開始。'
                        : '學生暫時離線。'}
            </p>
            {assigned ? (
              <p className="watch-lobby">
                {CHARTS[assigned.chartId]?.name}
                {' · '}
                {MODE_BY_ID[assigned.modeId]?.title}
                {' · '}
                {SHAPE_CHOICES.find((item) => item.id === assigned.shape)?.label}
                {' · '}
                {BOARD_SIZES.find((item) => item.id === assigned.sizeId)?.label}
                {' · '}
                {puzzleById(assigned.puzzleId).name}
              </p>
            ) : inLobby ? (
              <p className="watch-lobby">
                {liveMode?.title || '選關中'}
                {liveShape ? ` · ${liveShape.label}` : ''}
                {' · '}
                {CHARTS[live?.config?.chartId]?.name || ''}
                {liveSize ? ` · ${liveSize.label}` : ''}
                {livePuzzle ? ` · ${livePuzzle.name}` : ''}
              </p>
            ) : null}
            {canInvite ? (
              <>
                <p className="watch-url">{studentLink(session)}</p>
                <p className="watch-hint">請把完整連結傳給學生。若要更換課程，請新開一間並傳送新連結。</p>
              </>
            ) : !ended && !unavailable ? <p className="watch-hint">要邀請新學生，請新開一間教室。</p> : null}
            {roomError ? <p className="watch-error" role="alert">{roomError}</p> : null}
            <div className="watch-actions">
              {canInvite ? (
                <button className="start-btn" type="button" onClick={copyStudentLink}>
                  {copied ? '已複製' : '複製學生連結'}
                </button>
              ) : null}
              {!ended && !unavailable ? <EndClassControls pending={pending} onEnd={confirmEnd} /> : null}
              <button className="pref" type="button" onClick={startFresh} disabled={pending}>新開一間</button>
            </div>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="app is-home">
      <div className="grain" />
      <main className="home watch-desk">
        <section className="home-panel watch-panel">
          <p className="kicker">一對一教室</p>
          <h1>老師觀戰</h1>
          <p className="watch-hint">先選好這一關和圖片。開啟後把學生連結貼進 Zoom，學生不能再改。</p>
          <LessonSetup
            chartId={chartId}
            boardId={boardId}
            pieceId={pieceId}
            shape={shape}
            sizeId={sizeId}
            puzzleId={puzzleId}
            onChart={pickChart}
            onBoard={pickBoard}
            onPiece={pickPiece}
            onShape={setShape}
            onSize={setSizeId}
            onPuzzle={setPuzzleId}
          />
          {roomError ? <p className="watch-error" role="alert">{roomError}</p> : null}
          <div className="watch-actions">
            <button className="start-btn" type="button" onClick={openRoom} disabled={pending}>開啟教室</button>
            {editing ? <button className="pref" type="button" onClick={() => { setEditing(false); setRoomError(''); }} disabled={pending}>取消</button> : null}
          </div>
        </section>
      </main>
    </div>
  );
}
