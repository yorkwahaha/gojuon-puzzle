import { useCallback, useEffect, useMemo, useState } from 'react';
import PlayBoard from './PlayBoard.jsx';
import LessonSetup from './LessonSetup.jsx';
import { fittedSize } from './lesson.js';
import { BOARD_SIZES, sizeCount } from './grid.js';
import { modeIdOf, MODE_BY_ID } from './modes.js';
import { PUZZLES, puzzleById } from './puzzleImages.js';
import { playBgm, setMuted, setBgmMuted, stopBgm, unlockAudio } from './audio.js';
import { closePuzzle, formatTime, getLevelRecords, getWeakest, isPuzzleClear, loadPrefs, savePrefs } from './storage.js';
import {
  HEARTBEAT_MS,
  lobbySnapshot,
  parseLesson,
  parseRoomFromUrl,
  patchRoom,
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

function ClassroomReconnect({ occupied }) {
  return (
    <div className="class-lock" role="status" aria-live="polite">
      <span className="class-lock-seal">待</span>
      <h2>{occupied ? '教室已有學生' : '正在連接教室'}</h2>
      <p>{occupied ? '此頁會自動重試。請等對方離開，或請老師另開一間。' : '正在確認邀請，此頁會自動重試。'}</p>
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
};

function ClassroomGame({ room, invite }) {
  const [joined, setJoined] = useState(null);
  const [error, setError] = useState('');
  const lockedMessage = Object.hasOwn(LOCK_MESSAGES, error) ? LOCK_MESSAGES[error] : null;

  const pushLive = useCallback(async (payload) => {
    try {
      const result = await patchRoom(room, invite, payload);
      setJoined((current) => current || { lesson: result.lesson || (!invite ? parseLesson() : null) });
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [invite, room]);

  useEffect(() => {
    if (lockedMessage) return undefined;
    void pushLive({ phase: 'lobby' });
    const id = window.setInterval(() => void pushLive({}), HEARTBEAT_MS);
    return () => window.clearInterval(id);
  }, [lockedMessage, pushLive]);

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
        <div {...(error === 'occupied' ? { inert: '' } : {})}>
          <Game room={room} lesson={joined.lesson} pushLive={pushLive} />
        </div>
      ) : null}
      {!joined || error === 'occupied' ? <ClassroomReconnect occupied={error === 'occupied'} /> : null}
    </>
  );
}

function Game({ room, lesson, pushLive }) {
  const lessonMode = lesson ? lesson.modeId.split('-') : [];
  const [screen, setScreen] = useState('home');
  const [boardId, setBoardId] = useState(lessonMode[0] || 'kata');
  const [pieceId, setPieceId] = useState(lessonMode[1] || 'hira');
  const [chartId, setChartId] = useState(lesson?.chartId || 'seion');
  const [sizeId, setSizeId] = useState(() => fittedSize(
    lesson?.chartId || 'seion',
    (lessonMode[0] || 'kata') === 'listen',
    lesson?.sizeId || '8x4',
  ));
  const [shape, setShape] = useState(() => {
    if (lesson?.shape) return lesson.shape;
    return loadPrefs().shape === 'rect' ? 'rect' : 'jigsaw';
  });
  const [puzzleId, setPuzzleId] = useState(() => (lesson ? puzzleById(lesson.puzzleId).id : PUZZLES[0].id));
  const [muted, setMutedState] = useState(() => loadPrefs().muted);
  const [audioError, setAudioError] = useState(false);
  const [seed, setSeed] = useState(1);
  const puzzle = puzzleById(puzzleId);
  const modeId = modeIdOf(boardId, pieceId);
  const mode = MODE_BY_ID[modeId];
  const listen = boardId === 'listen';
  const size = BOARD_SIZES.find((item) => item.id === sizeId) || BOARD_SIZES[0];
  const locked = Boolean(lesson);
  const [levelTimes, setLevelTimes] = useState(() => loadPrefs().levels);
  const [closed, setClosed] = useState(() => loadPrefs().closed || {});
  const levelRecords = getLevelRecords(puzzle.id);
  const weakest = getWeakest(3);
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
    const prefs = loadPrefs();
    setLevelTimes(prefs.levels);
    setClosed(prefs.closed || {});
    setScreen('home');
  }

  function coverPuzzle() {
    closePuzzle(puzzle.id);
    setClosed(loadPrefs().closed || {});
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
          watching={watching}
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
              {watching ? <span className="watch-chip">老師觀看中 · {room}</span> : null}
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
