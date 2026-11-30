import { useEffect, useMemo, useState } from 'react';
import PlayBoard from './PlayBoard.jsx';
import LessonSetup from './LessonSetup.jsx';
import { fittedSize } from './lesson.js';
import { BOARD_SIZES, sizeCount } from './grid.js';
import { modeIdOf, MODE_BY_ID } from './modes.js';
import { PUZZLES, puzzleById } from './puzzleImages.js';
import { playBgm, setMuted, setBgmMuted, stopBgm, unlockAudio } from './audio.js';
import { closePuzzle, formatTime, getLevelRecords, getWeakest, isPuzzleClear, loadPrefs, savePrefs, watchProgress } from './storage.js';
import {
  HEARTBEAT_MS,
  createStudentSync,
  lobbySnapshot,
  parseLesson,
  parseRoomFromUrl,
} from './room.js';

function ClassroomLock({ title, message }) {
  return (
    <div className="class-lock" role="alert">
      <span className="class-lock-seal">鎖</span>
      <h2>{title}</h2>
      <p>{message}</p>
    </div>
  );
}

function ClassroomReconnect({ error }) {
  const occupied = error === 'occupied';
  const offline = error === 'offline';
  return (
    <div className="class-lock" role="status" aria-live="polite">
      <span className="class-lock-seal">待</span>
      <h2>{occupied ? '教室已有學生' : offline ? '教室暫時連不上' : '正在連接教室'}</h2>
      <p>{occupied ? '此頁會自動重試。請等對方離開，或請老師另開一間。'
        : offline ? '網路恢復後會自動接回這堂課。' : '正在確認邀請，此頁會自動重試。'}</p>
    </div>
  );
}

export default function App() {
  const [{ room, invite }] = useState(() => parseRoomFromUrl());
  return room ? <ClassroomGame room={room} invite={invite} /> : <Game />;
}

const LOCK_MESSAGES = {
  ended: ['老師已結束本次課程', '請向老師取得下一堂課的邀請連結。'],
  not_found: ['教室已過期', '請老師重新開啟教室，再用新的連結進來。'],
  invalid_invite: ['邀請連結無效', '請老師傳送完整的新教室連結。'],
  superseded: ['課程已在另一頁接續', '請回到接續課程的分頁。'],
};

function ClassroomGame({ room, invite }) {
  const [joined, setJoined] = useState(null);
  const [error, setError] = useState('');
  const lockedMessage = Object.hasOwn(LOCK_MESSAGES, error) ? LOCK_MESSAGES[error] : null;

  const [sync] = useState(() => createStudentSync(room, invite, setJoined, setError));

  useEffect(() => {
    if (lockedMessage) return undefined;
    void sync.tick();
    const id = window.setInterval(sync.tick, HEARTBEAT_MS);
    return () => window.clearInterval(id);
  }, [lockedMessage, sync]);

  if (lockedMessage) {
    return (
      <div className="app is-home">
        <div className="grain" />
        <ClassroomLock title={lockedMessage[0]} message={lockedMessage[1]} />
      </div>
    );
  }

  return (
    <>
      {joined ? (
        <Game room={room} lesson={joined.lesson || (!invite ? parseLesson() : null)}
          initialSnapshot={joined.snapshot} offline={error === 'offline'} pushLive={sync.publish} />
      ) : null}
      {joined && error === 'offline' ? <p className="watch-offline" role="status">教室同步中斷，連線恢復後會補送進度。</p> : null}
      {!joined ? <ClassroomReconnect error={error} /> : null}
    </>
  );
}

function Game({ room, lesson, initialSnapshot, offline, pushLive }) {
  const setup = lesson || initialSnapshot?.config;
  const lessonMode = setup ? setup.modeId.split('-') : [];
  const [restored, setRestored] = useState(() => initialSnapshot?.config?.seed != null
    && ['play', 'review', 'done'].includes(initialSnapshot.phase) ? initialSnapshot : null);
  const [screen, setScreen] = useState(restored ? 'play' : 'home');
  const [boardId, setBoardId] = useState(lessonMode[0] || 'kata');
  const [pieceId, setPieceId] = useState(lessonMode[1] || 'hira');
  const [chartId, setChartId] = useState(setup?.chartId || 'seion');
  const [sizeId, setSizeId] = useState(() => fittedSize(
    setup?.chartId || 'seion',
    (lessonMode[0] || 'kata') === 'listen',
    setup?.sizeId || '8x4',
  ));
  const [shape, setShape] = useState(() => {
    if (setup?.shape) return setup.shape;
    return loadPrefs().shape === 'rect' ? 'rect' : 'jigsaw';
  });
  const [puzzleId, setPuzzleId] = useState(() => (setup ? puzzleById(setup.puzzleId).id : PUZZLES[0].id));
  const [muted, setMutedState] = useState(() => loadPrefs().muted);
  const [audioError, setAudioError] = useState(false);
  const [seed, setSeed] = useState(restored?.config.seed ?? 1);
  const puzzle = puzzleById(puzzleId);
  const modeId = modeIdOf(boardId, pieceId);
  const mode = MODE_BY_ID[modeId];
  const listen = boardId === 'listen';
  const size = BOARD_SIZES.find((item) => item.id === sizeId) || BOARD_SIZES[0];
  const locked = Boolean(lesson);
  const [progress, setProgress] = useState(loadPrefs);
  const {levels: levelTimes, closed} = progress;
  useEffect(() => watchProgress(() => setProgress(loadPrefs())), []);
  const levelRecords = getLevelRecords(puzzle.id, levelTimes);
  const weakest = getWeakest(3, progress.mistakes);
  const puzzleClear = isPuzzleClear(levelTimes, puzzle.id);
  const revealed = puzzleClear && !closed[puzzle.id];
  const watching = Boolean(room);
  const playConfig = useMemo(
    () => ({ modeId, chartId, puzzle, sizeId, seed, shape }),
    [modeId, chartId, puzzle, seed, shape, sizeId]
  );

  useEffect(() => {
    setMuted(screen === 'play' && listen ? false : muted);
  }, [listen, muted, screen]);
  useEffect(() => stopBgm, []);
  useEffect(() => {
    if (!restored) return undefined;
    const resumeMusic = () => {
      cleanup();
      setBgmMuted(loadPrefs().bgmMuted);
      playBgm(puzzle.bgm);
    };
    const cleanup = () => {
      window.removeEventListener('pointerdown', resumeMusic, true);
      window.removeEventListener('keydown', resumeMusic, true);
    };
    window.addEventListener('pointerdown', resumeMusic, true);
    window.addEventListener('keydown', resumeMusic, true);
    return cleanup;
  }, [restored, puzzle]);

  function pickChart(id) {
    if (locked) return;
    setChartId(id);
    setSizeId((current) => fittedSize(id, listen, current));
  }

  function pickBoard(id) {
    if (locked || id === pieceId) return;
    setBoardId(id);
    setSizeId((current) => fittedSize(chartId, id === 'listen', current));
  }

  function pickPiece(id) {
    if (locked || id === boardId) return;
    setPieceId(id);
  }

  function start() {
    if (!mode) return;
    if (!unlockAudio() && listen) {
      setAudioError(true);
      return;
    }
    setAudioError(false);
    setBgmMuted(loadPrefs().bgmMuted);
    playBgm(puzzle.bgm);
    setSeed((Date.now() ^ Math.floor(Math.random() * 1e6)) >>> 0);
    setScreen('play');
  }

  function leavePlay() {
    stopBgm();
    setRestored(null);
    setProgress(loadPrefs());
    setScreen('home');
  }

  function coverPuzzle() {
    closePuzzle(puzzle.id);
    setProgress(loadPrefs());
  }

  useEffect(() => {
    if (!pushLive || screen !== 'home') return;
    void pushLive(lobbySnapshot({ modeId, chartId, puzzleId, sizeId, shape }));
  }, [screen, modeId, chartId, puzzleId, sizeId, shape, pushLive]);

  if (screen === 'play') {
    return (
      <div className="app is-play">
        <div className="grain" />
        <PlayBoard
          config={playConfig}
          offline={offline}
          watching={watching && !offline}
          restored={restored}
          onLiveState={watching ? pushLive : undefined}
          onExit={leavePlay}
        />
      </div>
    );
  }

  return (
    <div className="app is-home">
      <div className="grain" />
      <main className="home">
        <section className="home-stage">
          <p className="kicker">假名拼圖</p>
          <div className={`home-frame${revealed ? '' : ' is-fogged'}`}>
            <div className={`home-mat${revealed ? '' : ' is-fogged'}`}>
              <img src={puzzle.url} alt="" />
            </div>
            {revealed ? (
              <button className="fog-btn" type="button" onClick={coverPuzzle}>重新霧化</button>
            ) : null}
            <span className="home-seal" aria-hidden="true">{revealed ? '完' : '霧'}</span>
            <div className="home-frame-meta">
              <strong>{puzzle.name}</strong>
              <span>{size.label} · {sizeCount(size)} 片</span>
            </div>
          </div>
          <p className="level-record">
            {levelRecords.length
              ? levelRecords.map((record) => {
                const recordSize = BOARD_SIZES.find((item) => item.id === record.sizeId);
                return `${recordSize?.label || record.sizeId} ${formatTime(record.ms)}`;
              }).join('  ·  ')
              : '此關卡尚未過關'}
          </p>
          {weakest.length ? (
            <p className="level-record">常錯 {weakest.map((item) => `${item.kana || item.romaji} ${item.count}`).join(' · ')}</p>
          ) : null}
        </section>

        <section className="home-panel">
          <header className="home-panel-top">
            <div>
              <h1>霧繪五十音</h1>
              <p className="home-mode">{mode?.title} · {shape === 'rect' ? '進階（純四角）' : '入門（凹凸邊）'}</p>
            </div>
            <div className="home-tools">
              <button
                className={`pref${!muted ? ' is-on' : ''}`}
                type="button"
                onClick={() => {
                  const next = !muted;
                  setMutedState(next);
                  setMuted(next);
                  savePrefs({ muted: next });
                }}
              >
                {muted ? '發音關' : '發音開'}
              </button>
              {watching && !offline ? <span className="watch-chip">教室已連線 · {room}</span> : null}
            </div>
          </header>

          {locked ? (
            <p className="watch-hint">這一關和圖片由老師指定，直接開始即可。</p>
          ) : (
            <LessonSetup
              chartId={chartId}
              boardId={boardId}
              pieceId={pieceId}
              shape={shape}
              sizeId={sizeId}
              puzzleId={puzzleId}
              levelTimes={levelTimes}
              closed={closed}
              onChart={pickChart}
              onBoard={pickBoard}
              onPiece={pickPiece}
              onShape={(id) => {
                setShape(id);
                savePrefs({ shape: id });
              }}
              onSize={setSizeId}
              onPuzzle={setPuzzleId}
            />
          )}

          <button className="start-btn" type="button" onClick={start} disabled={!mode}>
            開始揭霧
          </button>
          {listen && muted ? <p className="watch-hint">純音檔遊玩時會開啟發音。</p> : null}
          {listen && audioError ? <p className="watch-error" role="alert">目前無法播放假名發音。請換用支援音訊的瀏覽器。</p> : null}
        </section>
      </main>
    </div>
  );
}
