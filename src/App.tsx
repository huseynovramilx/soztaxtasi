import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  HelpCircle,
  Lightbulb,
  PlusCircle,
  RefreshCw,
  RotateCcw,
  Shuffle,
  SkipForward,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  azUpper,
  createRng,
  isAzLetter,
  type AzLetter,
  type RackTile,
} from './core/alphabet';
import {
  BOARD_SIZE,
  CENTER_COORD,
  RACK_SIZE,
  isBoardEmpty,
  type DraftPlacement,
} from './core/board';
import {
  AzDictionary,
  type RawLemmaMetaJson,
  type RawLexiconJson,
  type WordExplanation,
} from './core/dictionary';
import {
  applyAction,
  createInitialGame,
  previewDraftMove,
  type AiDifficulty,
  type GameAction,
  type GameMode,
  type GameState,
} from './core/engine';
import type { AiWorkerRequest, AiWorkerResponse } from './ai/ai.worker';
import type { GeneratedMove } from './ai/movegen';
import { chooseAiAction, getPlayerHints } from './ai/evaluator';
import {
  DEFAULT_PREFS,
  DEFAULT_STATS,
  loadActiveGame,
  loadPlayerStats,
  loadPreferences,
  recordCompletedGame,
  saveActiveGame,
  savePreferences,
  type PlayerStats,
  type UserPreferences,
} from './session/gameStorage';
import { BoardGrid, type CursorState } from './ui/components/BoardGrid';
import {
  BlankPickerModal,
  EndgameModal,
  ExchangeModal,
  HintsModal,
  NewGameModal,
  RulesModal,
  StatsModal,
  TileBagModal,
} from './ui/components/Modals';
import { soundFX } from './ui/utils/sound';

interface PendingBlankTarget {
  tile: RackTile;
  row: number;
  col: number;
  advanceCursor: boolean;
}

export function App() {
  const [dict, setDict] = useState<AzDictionary | null>(null);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);

  // Current turn local UI states
  const [drafts, setDrafts] = useState<DraftPlacement[]>([]);
  const [rackOrderIds, setRackOrderIds] = useState<string[]>([]);
  const [selectedRackTileId, setSelectedRackTileId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<CursorState | null>({
    row: CENTER_COORD,
    col: CENTER_COORD,
    direction: 'H',
  });
  const [pendingBlank, setPendingBlank] = useState<PendingBlankTarget | null>(null);
  const [passCurtainOpen, setPassCurtainOpen] = useState(false);

  // Modals & UI panels
  const [showNewGameModal, setShowNewGameModal] = useState(false);
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [showBagModal, setShowBagModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [showHintsModal, setShowHintsModal] = useState(false);
  const [dismissedEndgameId, setDismissedEndgameId] = useState<string | null>(null);

  const [hints, setHints] = useState<GeneratedMove[]>([]);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [inspectedWord, setInspectedWord] = useState<WordExplanation | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [stats, setStats] = useState<PlayerStats>(DEFAULT_STATS);
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFS);

  const workerRef = useRef<Worker | null>(null);
  const reqSeqRef = useRef(1);
  const recordedEndgameRef = useRef<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  // Initialize dictionary, Web Worker, preferences, stats, and saved/fresh game
  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        const [savedPrefs, savedStats, savedGame, lexRes] = await Promise.all([
          loadPreferences(),
          loadPlayerStats(),
          loadActiveGame(),
          fetch('./dict/lexicon.json'),
        ]);
        if (!lexRes.ok) {
          throw new Error(`Lüğət yüklənmədi (HTTP ${lexRes.status})`);
        }
        const lexJson = (await lexRes.json()) as RawLexiconJson;
        if (cancelled) return;

        const compiledDict = AzDictionary.fromLexiconJson(lexJson);

        // Spawn AI Web Worker
        try {
          const worker = new Worker(new URL('./ai/ai.worker.ts', import.meta.url), {
            type: 'module',
          });
          workerRef.current = worker;
          const initMsg: AiWorkerRequest = {
            type: 'INIT_DICT',
            requestId: reqSeqRef.current++,
            lexicon: lexJson,
          };
          worker.postMessage(initMsg);
        } catch {
          workerRef.current = null;
        }

        setPrefs(savedPrefs);
        soundFX.enabled = savedPrefs.soundEnabled;
        setStats(savedStats);
        setDict(compiledDict);

        const initial =
          savedGame ??
          createInitialGame({
            mode: 'vs_ai',
            aiDifficulty: savedPrefs.defaultDifficulty,
          });
        setGameState(initial);
        if (!isBoardEmpty(initial.board)) {
          setCursor(null);
        }

        // Load lemma gloss metadata asynchronously without blocking gameplay
        fetch('./dict/lemmas.json')
          .then((r) => (r.ok ? (r.json() as Promise<RawLemmaMetaJson>) : null))
          .then((meta) => {
            if (meta && !cancelled) {
              compiledDict.attachLemmaMetadata(meta);
            }
          })
          .catch(() => {});
      } catch (err) {
        if (!cancelled) {
          setLoadingError(err instanceof Error ? err.message : String(err));
        }
      }
    }

    boot();
    return () => {
      cancelled = true;
      workerRef.current?.terminate();
    };
  }, []);

  // Keep rack order synchronized with active player's rack
  const activePlayer = gameState ? gameState.players[gameState.currentPlayerIndex] : null;
  const usedDraftIds = useMemo(() => new Set(drafts.map((d) => d.tile.id)), [drafts]);

  const visibleRackTiles = useMemo(() => {
    if (!activePlayer || activePlayer.isAi) {
      // During AI's turn in vs_ai mode, keep showing human player's (players[0]) rack
      const humanRack = gameState?.players[0]?.rack ?? [];
      return humanRack;
    }
    const available = activePlayer.rack.filter((t) => !usedDraftIds.has(t.id));
    if (rackOrderIds.length === 0) return available;
    const rank = new Map(rackOrderIds.map((id, i) => [id, i]));
    return [...available].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
  }, [activePlayer, gameState, usedDraftIds, rackOrderIds]);

  const aiThinking = Boolean(
    dict && gameState && gameState.status === 'playing' && activePlayer?.isAi,
  );

  const canHumanInteract = Boolean(
    dict &&
      gameState &&
      gameState.status === 'playing' &&
      activePlayer &&
      !activePlayer.isAi &&
      !passCurtainOpen &&
      !aiThinking,
  );

  // Live pre-submit evaluation (User requirement #2: check validity & score BEFORE pressing Oyna)
  const preview = useMemo(() => {
    if (!dict || !gameState) {
      return {
        status: 'empty' as const,
        analysis: {
          validGeometry: false,
          words: [],
          bingoBonus: 0,
          totalScore: 0,
        },
        wordChecks: [],
        invalidWords: [],
        totalScore: 0,
        bingoBonus: 0,
        anchorCell: null,
        messageAz: '',
      };
    }
    return previewDraftMove(gameState, drafts, dict);
  }, [dict, gameState, drafts]);

  // Persist game state & record stats upon completion
  const commitNextState = useCallback(
    (nextState: GameState, playBingoCheck?: number) => {
      setGameState(nextState);
      setDrafts([]);
      setSelectedRackTileId(null);
      setRackOrderIds(nextState.players[nextState.currentPlayerIndex].rack.map((t) => t.id));
      saveActiveGame(nextState);

      if (
        dict &&
        nextState.moveHistory.length > 0
      ) {
        const lastEntry = nextState.moveHistory[nextState.moveHistory.length - 1];
        if (lastEntry.type === 'play' && lastEntry.words && lastEntry.words.length > 0) {
          const exp = dict.explainWord(lastEntry.words[0].word);
          if (exp) setInspectedWord(exp);
        }
      }

      if (playBingoCheck !== undefined) {
        soundFX.playWordSuccess(playBingoCheck > 0);
      }

      if (
        nextState.mode === 'pass_and_play' &&
        nextState.status === 'playing'
      ) {
        setPassCurtainOpen(true);
      }

      if (
        nextState.status === 'finished' &&
        recordedEndgameRef.current !== nextState.gameId
      ) {
        recordedEndgameRef.current = nextState.gameId;
        recordCompletedGame(nextState).then(setStats);
      }
    },
    [dict],
  );

  // Trigger AI turn automatically when activePlayer.isAi is true
  useEffect(() => {
    if (!dict || !gameState || gameState.status !== 'playing') return;
    const current = gameState.players[gameState.currentPlayerIndex];
    if (!current.isAi) return;

    let cancelled = false;

    const timer = window.setTimeout(() => {
      const difficulty = current.aiDifficulty ?? 'orta';
      const worker = workerRef.current;

      const handleAction = (action: GameAction) => {
        if (cancelled) return;
        const res = applyAction(gameState, action, dict);
        if (res.ok) {
          const lastMove = res.state.moveHistory[res.state.moveHistory.length - 1];
          commitNextState(
            res.state,
            lastMove?.type === 'play' ? (lastMove.bingoBonus ?? 0) : undefined,
          );
        }
      };

      if (worker) {
        const reqId = reqSeqRef.current++;
        const onMsg = (ev: MessageEvent<AiWorkerResponse>) => {
          if (ev.data.requestId !== reqId) return;
          worker.removeEventListener('message', onMsg);
          if (ev.data.type === 'AI_MOVE_RESULT') {
            handleAction(ev.data.action);
          } else {
            const fallback = chooseAiAction(gameState, dict, difficulty);
            handleAction(fallback.action);
          }
        };
        worker.addEventListener('message', onMsg);
        const req: AiWorkerRequest = {
          type: 'COMPUTE_AI_MOVE',
          requestId: reqId,
          state: gameState,
          difficulty,
        };
        worker.postMessage(req);
      } else {
        const fallback = chooseAiAction(gameState, dict, difficulty);
        handleAction(fallback.action);
      }
    }, 440);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dict, gameState, commitNextState]);

  // Helper to advance cursor to next empty square along cursor direction
  const advanceCursorFrom = useCallback(
    (
      row: number,
      col: number,
      direction: 'H' | 'V',
      nextDrafts: readonly DraftPlacement[],
    ) => {
      if (!gameState) return;
      const occupiedDrafts = new Set(nextDrafts.map((d) => `${d.row},${d.col}`));
      let nr = row + (direction === 'V' ? 1 : 0);
      let nc = col + (direction === 'H' ? 1 : 0);
      while (nr < BOARD_SIZE && nc < BOARD_SIZE) {
        if (gameState.board[nr][nc] === null && !occupiedDrafts.has(`${nr},${nc}`)) {
          setCursor({ row: nr, col: nc, direction });
          return;
        }
        nr += direction === 'V' ? 1 : 0;
        nc += direction === 'H' ? 1 : 0;
      }
      setCursor(null);
    },
    [gameState],
  );

  const placeTileAt = useCallback(
    (tile: RackTile, row: number, col: number, advance: boolean, explicitLetter?: AzLetter) => {
      if (!gameState || gameState.board[row][col] !== null) return;
      if (drafts.some((d) => d.row === row && d.col === col)) return;

      if (tile.isBlank && !explicitLetter) {
        setPendingBlank({ tile, row, col, advanceCursor: advance });
        return;
      }

      const assignedLetter: AzLetter = tile.isBlank
        ? explicitLetter!
        : (tile.letter as AzLetter);

      const nextDrafts = [
        ...drafts.filter((d) => d.tile.id !== tile.id),
        { row, col, tile, assignedLetter },
      ];
      setDrafts(nextDrafts);
      setSelectedRackTileId(null);
      soundFX.playTilePlace();

      if (advance && cursor) {
        advanceCursorFrom(row, col, cursor.direction, nextDrafts);
      }
    },
    [gameState, drafts, cursor, advanceCursorFrom],
  );

  const handleCellClick = useCallback(
    (row: number, col: number) => {
      if (!canHumanInteract || !activePlayer) return;

      if (selectedRackTileId) {
        const tile = activePlayer.rack.find((t) => t.id === selectedRackTileId);
        if (tile && !usedDraftIds.has(tile.id)) {
          const dir = cursor?.direction ?? 'H';
          placeTileAt(tile, row, col, false);
          // Set cursor right after placed cell for smooth sequential tapping
          setCursor({ row, col, direction: dir });
          return;
        }
      }

      // Toggle or move directional cursor
      soundFX.playTileTap();
      setCursor((prev) => {
        if (prev && prev.row === row && prev.col === col) {
          return { row, col, direction: prev.direction === 'H' ? 'V' : 'H' };
        }
        return { row, col, direction: prev?.direction ?? 'H' };
      });
    },
    [canHumanInteract, activePlayer, selectedRackTileId, usedDraftIds, cursor, placeTileAt],
  );

  const handleRackTileClick = useCallback(
    (tile: RackTile) => {
      if (!canHumanInteract || !gameState) return;
      soundFX.playTileTap();

      // If user already placed a cursor on an empty square and no rack tile is selected, place directly at cursor!
      if (
        cursor &&
        selectedRackTileId === null &&
        gameState.board[cursor.row][cursor.col] === null &&
        !drafts.some((d) => d.row === cursor.row && d.col === cursor.col)
      ) {
        placeTileAt(tile, cursor.row, cursor.col, true);
        return;
      }

      setSelectedRackTileId((prev) => (prev === tile.id ? null : tile.id));
    },
    [canHumanInteract, gameState, cursor, selectedRackTileId, drafts, placeTileAt],
  );

  const handleRecallDraftAt = useCallback(
    (row: number, col: number) => {
      soundFX.playTileTap();
      setDrafts((prev) => prev.filter((d) => !(d.row === row && d.col === col)));
      setCursor((prev) => ({ row, col, direction: prev?.direction ?? 'H' }));
    },
    [],
  );

  const handleRecallAllDrafts = useCallback(() => {
    if (drafts.length === 0) return;
    soundFX.playTileTap();
    setDrafts([]);
    setSelectedRackTileId(null);
    if (gameState && isBoardEmpty(gameState.board)) {
      setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
    }
  }, [drafts.length, gameState]);

  const handleShuffleRack = useCallback(() => {
    if (!activePlayer) return;
    soundFX.playTileTap();
    const ids = visibleRackTiles.map((t) => t.id);
    const rng = createRng(Date.now());
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = ids[i];
      ids[i] = ids[j];
      ids[j] = tmp;
    }
    setRackOrderIds(ids);
  }, [activePlayer, visibleRackTiles]);

  const handlePlaySubmit = useCallback(() => {
    if (!dict || !gameState || !canHumanInteract) return;
    if (preview.status !== 'valid') {
      soundFX.playInvalid();
      if (preview.messageAz) showToast(preview.messageAz);
      return;
    }

    const res = applyAction(
      gameState,
      {
        type: 'PLAY_TILES',
        placements: drafts.map((d) => ({
          tileId: d.tile.id,
          row: d.row,
          col: d.col,
          assignedLetter: d.assignedLetter,
        })),
      },
      dict,
    );

    if (!res.ok) {
      soundFX.playInvalid();
      showToast(res.errorAz ?? 'Gediş mümkün deyil.');
      return;
    }

    commitNextState(res.state, preview.bingoBonus);
  }, [dict, gameState, canHumanInteract, preview, drafts, commitNextState, showToast]);

  const handlePassTurn = useCallback(() => {
    if (!dict || !gameState || !canHumanInteract) return;
    setDrafts([]);
    const res = applyAction(gameState, { type: 'PASS_TURN' }, dict);
    if (res.ok) {
      soundFX.playTileTap();
      commitNextState(res.state);
    }
  }, [dict, gameState, canHumanInteract, commitNextState]);

  const handleConfirmExchange = useCallback(
    (tileIds: string[]) => {
      if (!dict || !gameState || !canHumanInteract) return;
      setShowExchangeModal(false);
      setDrafts([]);
      const res = applyAction(gameState, { type: 'EXCHANGE_TILES', tileIds }, dict);
      if (res.ok) {
        soundFX.playTilePlace();
        commitNextState(res.state);
      } else if (res.errorAz) {
        showToast(res.errorAz);
      }
    },
    [dict, gameState, canHumanInteract, commitNextState, showToast],
  );

  const handleOpenHints = useCallback(() => {
    if (!dict || !gameState || !canHumanInteract) return;
    setDrafts([]);
    setShowHintsModal(true);
    setHintsLoading(true);

    const worker = workerRef.current;
    if (worker) {
      const reqId = reqSeqRef.current++;
      const onMsg = (ev: MessageEvent<AiWorkerResponse>) => {
        if (ev.data.requestId !== reqId) return;
        worker.removeEventListener('message', onMsg);
        setHintsLoading(false);
        if (ev.data.type === 'HINTS_RESULT') {
          setHints(ev.data.hints);
        } else {
          setHints(getPlayerHints(gameState, dict, 3));
        }
      };
      worker.addEventListener('message', onMsg);
      const req: AiWorkerRequest = {
        type: 'COMPUTE_HINTS',
        requestId: reqId,
        state: gameState,
        limit: 3,
      };
      worker.postMessage(req);
    } else {
      setHints(getPlayerHints(gameState, dict, 3));
      setHintsLoading(false);
    }
  }, [dict, gameState, canHumanInteract]);

  const handleApplyHintToBoard = useCallback(
    (move: GeneratedMove) => {
      if (!activePlayer) return;
      const rackMap = new Map(activePlayer.rack.map((t) => [t.id, t]));
      const nextDrafts: DraftPlacement[] = [];
      for (const p of move.placements) {
        const tile = rackMap.get(p.tileId);
        if (tile) {
          nextDrafts.push({
            row: p.row,
            col: p.col,
            tile,
            assignedLetter: p.assignedLetter,
          });
        }
      }
      setDrafts(nextDrafts);
      setShowHintsModal(false);
      soundFX.playTilePlace();
    },
    [activePlayer],
  );

  const handleInspectCommittedCell = useCallback(
    (row: number, col: number) => {
      if (!dict || !gameState) return;
      const b = gameState.board;
      if (!b[row][col]) return;

      // Extract horizontal word if >= 2, else vertical word
      let c0 = col;
      while (c0 > 0 && b[row][c0 - 1] !== null) c0--;
      let c1 = col;
      while (c1 + 1 < BOARD_SIZE && b[row][c1 + 1] !== null) c1++;

      let wordStr = '';
      if (c1 - c0 + 1 >= 2) {
        for (let c = c0; c <= c1; c++) wordStr += b[row][c]!.letter;
      } else {
        let r0 = row;
        while (r0 > 0 && b[r0 - 1][col] !== null) r0--;
        let r1 = row;
        while (r1 + 1 < BOARD_SIZE && b[r1 + 1][col] !== null) r1++;
        if (r1 - r0 + 1 >= 2) {
          for (let r = r0; r <= r1; r++) wordStr += b[r][col]!.letter;
        }
      }

      if (wordStr) {
        const exp = dict.explainWord(wordStr);
        if (exp) {
          soundFX.playTileTap();
          setInspectedWord(exp);
        }
      }
    },
    [dict, gameState],
  );

  // Desktop physical keyboard support (type Azerbaijani letters directly onto cursor!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!canHumanInteract || !activePlayer || !gameState) return;
      if (
        pendingBlank ||
        showNewGameModal ||
        showExchangeModal ||
        showBagModal ||
        showRulesModal ||
        showStatsModal ||
        showHintsModal
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape') {
        handleRecallAllDrafts();
        return;
      }

      if (e.key === 'Backspace') {
        if (drafts.length > 0) {
          e.preventDefault();
          const last = drafts[drafts.length - 1];
          setDrafts((prev) => prev.slice(0, -1));
          setCursor((prev) => ({
            row: last.row,
            col: last.col,
            direction: prev?.direction ?? 'H',
          }));
          soundFX.playTileTap();
        }
        return;
      }

      if (e.key === 'Enter' && drafts.length > 0 && preview.status === 'valid') {
        e.preventDefault();
        handlePlaySubmit();
        return;
      }

      if (e.key.length === 1 && cursor) {
        const up = azUpper(e.key);
        if (!isAzLetter(up)) return;
        if (
          gameState.board[cursor.row][cursor.col] !== null ||
          drafts.some((d) => d.row === cursor.row && d.col === cursor.col)
        ) {
          return;
        }

        const available = activePlayer.rack.filter((t) => !usedDraftIds.has(t.id));
        const exactTile = available.find((t) => !t.isBlank && t.letter === up);
        if (exactTile) {
          e.preventDefault();
          placeTileAt(exactTile, cursor.row, cursor.col, true);
          return;
        }
        const blankTile = available.find((t) => t.isBlank);
        if (blankTile) {
          e.preventDefault();
          placeTileAt(blankTile, cursor.row, cursor.col, true, up);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    canHumanInteract,
    activePlayer,
    gameState,
    pendingBlank,
    showNewGameModal,
    showExchangeModal,
    showBagModal,
    showRulesModal,
    showStatsModal,
    showHintsModal,
    drafts,
    preview.status,
    cursor,
    usedDraftIds,
    placeTileAt,
    handleRecallAllDrafts,
    handlePlaySubmit,
  ]);

  const handleStartNewGame = useCallback(
    (opts: { mode: GameMode; aiDifficulty: AiDifficulty }) => {
      const nextPrefs: UserPreferences = {
        ...prefs,
        defaultDifficulty: opts.aiDifficulty,
      };
      setPrefs(nextPrefs);
      savePreferences(nextPrefs);

      const fresh = createInitialGame({
        mode: opts.mode,
        aiDifficulty: opts.aiDifficulty,
      });
      recordedEndgameRef.current = null;
      setDismissedEndgameId(null);
      setShowNewGameModal(false);
      setPassCurtainOpen(false);
      setInspectedWord(null);
      setDrafts([]);
      setSelectedRackTileId(null);
      setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
      setGameState(fresh);
      saveActiveGame(fresh);
      soundFX.playTilePlace();
    },
    [prefs],
  );

  const toggleSound = () => {
    const nextEnabled = !prefs.soundEnabled;
    soundFX.enabled = nextEnabled;
    const nextPrefs = { ...prefs, soundEnabled: nextEnabled };
    setPrefs(nextPrefs);
    savePreferences(nextPrefs);
  };

  if (loadingError) {
    return (
      <main className="app-shell" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div className="panel-card" style={{ maxWidth: 440, textAlign: 'center' }}>
          <h1 className="brand-title" style={{ marginBottom: 8 }}>
            SözTaxtası
          </h1>
          <p style={{ color: 'var(--invalid-500)', fontSize: '0.9rem' }}>{loadingError}</p>
          <button className="btn-play" onClick={() => window.location.reload()}>
            Yenidən cəhd et
          </button>
        </div>
      </main>
    );
  }

  if (!dict || !gameState) {
    return (
      <main className="app-shell" style={{ justifyContent: 'center', alignItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
          <div
            className="brand-tile"
            style={{ width: 54, height: 54, fontSize: '1.8rem', margin: '0 auto 12px' }}
          >
            Ə<span>1</span>
          </div>
          <h1 className="brand-title">SözTaxtası</h1>
          <p style={{ fontSize: '0.86rem', color: 'var(--walnut-600)', marginTop: 6 }}>
            Azərbaycan lüğəti hazırlanır...
          </p>
        </div>
      </main>
    );
  }

  const p0 = gameState.players[0];
  const p1 = gameState.players[1];
  const viewerIdx: 0 | 1 =
    gameState.mode === 'pass_and_play' ? gameState.currentPlayerIndex : 0;

  let bannerClass = 'live-preview-banner live-preview-banner--idle';
  let bannerText = aiThinking
    ? `${p1.name} düşünür...`
    : isBoardEmpty(gameState.board) && drafts.length === 0
      ? 'İlk sözü mərkəzi ★ (H8) xanasından keçirərək düzün'
      : 'Rəfdən hərf seçib taxtaya toxunun (və ya klaviatura ilə yazın)';

  if (drafts.length > 0) {
    if (preview.status === 'valid') {
      bannerClass = 'live-preview-banner live-preview-banner--valid';
      bannerText = `✓ Keçərlidir: ${preview.messageAz}`;
    } else if (preview.status === 'invalid_words') {
      bannerClass = 'live-preview-banner live-preview-banner--invalid';
      bannerText = `✕ ${preview.messageAz}`;
    } else {
      bannerClass = 'live-preview-banner live-preview-banner--warn';
      bannerText = preview.messageAz;
    }
  } else if (toastMsg) {
    bannerClass = 'live-preview-banner live-preview-banner--warn';
    bannerText = toastMsg;
  }

  const showEndgameModal =
    gameState.status === 'finished' && dismissedEndgameId !== gameState.gameId;

  return (
    <div className="app-shell">
      {/* Header */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-tile" aria-hidden="true">
            Ə<span>1</span>
          </div>
          <div>
            <h1 className="brand-title">SözTaxtası</h1>
            <div className="brand-subtitle">
              Azərbaycan Dilində Söz Oyunu · {dict.wordCount.toLocaleString('az-Latn-AZ')} söz forması
            </div>
          </div>
        </div>

        <nav className="topbar-actions" aria-label="Oyun idarəetmə menyusu">
          <button
            id="zoom-board-btn"
            className="icon-btn"
            onClick={() => setZoomed((z) => !z)}
            title={zoomed ? 'Kiçilt' : 'Taxtanı böyüt'}
          >
            {zoomed ? <ZoomOut size={16} /> : <ZoomIn size={16} />}
            <span className="btn-text-desktop">{zoomed ? 'Kiçilt' : 'Böyüt'}</span>
          </button>

          <button
            id="open-stats-btn"
            className="icon-btn"
            onClick={() => setShowStatsModal(true)}
            title="Statistika"
          >
            <BarChart3 size={16} />
            <span className="btn-text-desktop">Statistika</span>
          </button>

          <button
            id="open-rules-btn"
            className="icon-btn"
            onClick={() => setShowRulesModal(true)}
            title="Qaydalar"
          >
            <HelpCircle size={16} />
            <span className="btn-text-desktop">Qaydalar</span>
          </button>

          <button
            id="toggle-sound-btn"
            className="icon-btn"
            onClick={toggleSound}
            title={prefs.soundEnabled ? 'Səsi bağla' : 'Səsi aç'}
          >
            {prefs.soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>

          <button
            id="new-game-btn"
            className="icon-btn icon-btn--primary"
            onClick={() => setShowNewGameModal(true)}
          >
            <PlusCircle size={16} />
            <span>Yeni Oyun</span>
          </button>
        </nav>
      </header>

      {/* Main Workspace */}
      <main className="game-workspace">
        {/* Left Column: Board + Player Tray */}
        <section className="board-column" aria-label="Oyun taxtası və hərf rəfi">
          <BoardGrid
            board={gameState.board}
            drafts={drafts}
            preview={preview}
            lastMoveCoords={gameState.lastMoveCoords}
            cursor={canHumanInteract ? cursor : null}
            zoomed={zoomed}
            canInteract={canHumanInteract}
            onCellClick={handleCellClick}
            onRecallDraftAt={handleRecallDraftAt}
            onDropRackTileOnCell={(tileId, r, c) => {
              if (!activePlayer) return;
              const tile = activePlayer.rack.find((t) => t.id === tileId);
              if (tile) placeTileAt(tile, r, c, false);
            }}
            onMoveDraftToCell={(fr, fc, tr, tc) => {
              const existingDraft = drafts.find((d) => d.row === fr && d.col === fc);
              if (!existingDraft) return;
              setDrafts((prev) => [
                ...prev.filter((d) => !(d.row === fr && d.col === fc)),
                { ...existingDraft, row: tr, col: tc },
              ]);
              soundFX.playTilePlace();
            }}
            onInspectCommittedCell={handleInspectCommittedCell}
          />

          {/* Player Rack & Pre-Submit Live Validation Strip */}
          <div className="player-tray-panel">
            <div id="live-validation-banner" className={bannerClass} role="status" aria-live="polite">
              <span>{bannerText}</span>
              {drafts.length > 0 && preview.status === 'valid' && (
                <strong>+{preview.totalScore} xal</strong>
              )}
            </div>

            {passCurtainOpen && gameState.mode === 'pass_and_play' ? (
              <div className="rack-stand">
                <button
                  id="reveal-rack-btn"
                  className="btn-play"
                  onClick={() => setPassCurtainOpen(false)}
                >
                  Növbə: {activePlayer?.name} — Rəfi Göstər
                </button>
              </div>
            ) : (
              <div className="rack-stand" role="region" aria-label="Sizin hərf daşlarınız">
                {visibleRackTiles.map((tile) => {
                  const isSelected = selectedRackTileId === tile.id;
                  return (
                    <button
                      key={tile.id}
                      id={`rack-tile-${tile.id}`}
                      className={`rack-tile-btn ${isSelected ? 'rack-tile-btn--selected' : ''}`}
                      disabled={!canHumanInteract}
                      draggable={canHumanInteract}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/rack-tile-id', tile.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={() => handleRackTileClick(tile)}
                      aria-label={
                        tile.isBlank
                          ? 'Joker ulduz daşı, 0 xal'
                          : `${tile.letter} hərfi, ${tile.points} xal`
                      }
                    >
                      <span
                        className="rack-tile-btn__letter"
                        style={tile.isBlank ? { color: 'var(--tile-ink-blank)' } : undefined}
                      >
                        {tile.isBlank ? '★' : tile.letter}
                      </span>
                      <span className="rack-tile-btn__pts">{tile.points}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="action-bar">
              {drafts.length > 0 ? (
                <button
                  id="recall-tiles-btn"
                  className="btn-secondary"
                  onClick={handleRecallAllDrafts}
                  disabled={!canHumanInteract}
                  title="Qoyulmuş hərfləri rəfə qaytar"
                >
                  <RotateCcw size={15} />
                  <span>Geri yığ</span>
                </button>
              ) : (
                <button
                  id="shuffle-rack-btn"
                  className="btn-secondary"
                  onClick={handleShuffleRack}
                  disabled={!canHumanInteract}
                  title="Rəfdəki hərfləri qarışdır"
                >
                  <Shuffle size={15} />
                  <span>Qarışdır</span>
                </button>
              )}

              <button
                id="hint-btn"
                className="btn-secondary"
                onClick={handleOpenHints}
                disabled={!canHumanInteract}
                title="Mümkün söz ipucları"
              >
                <Lightbulb size={15} />
                <span>İpucu</span>
              </button>

              <button
                id="exchange-btn"
                className="btn-secondary"
                onClick={() => setShowExchangeModal(true)}
                disabled={!canHumanInteract || gameState.bag.length < RACK_SIZE}
                title={
                  gameState.bag.length < RACK_SIZE
                    ? 'Torbada ən azı 7 daş olmalıdır'
                    : 'Hərfləri torba ilə dəyişdir'
                }
              >
                <RefreshCw size={15} />
                <span>Dəyiş</span>
              </button>

              <button
                id="pass-turn-btn"
                className="btn-secondary"
                onClick={handlePassTurn}
                disabled={!canHumanInteract}
                title="Növbəni ötür"
              >
                <SkipForward size={15} />
                <span>Keç</span>
              </button>

              <button
                id="submit-play-btn"
                className="btn-play"
                disabled={!canHumanInteract || preview.status !== 'valid'}
                onClick={handlePlaySubmit}
              >
                <span>
                  Oyna{preview.status === 'valid' ? ` (+${preview.totalScore})` : ''}
                </span>
              </button>
            </div>
          </div>
        </section>

        {/* Right Column: Scoreboard, Word Inspector, Move History */}
        <aside className="side-column">
          {/* Scoreboard */}
          <div className="scoreboard">
            <div
              className={`score-card ${gameState.currentPlayerIndex === 0 && gameState.status === 'playing' ? 'score-card--active' : ''}`}
            >
              <div className="score-card__header">
                <span className="score-card__name">{p0.name}</span>
                {gameState.currentPlayerIndex === 0 && gameState.status === 'playing' && (
                  <span className="turn-badge">Sizin növbə</span>
                )}
              </div>
              <div id="player-0-score" className="score-card__points">
                {p0.score}
              </div>
            </div>

            <button
              id="open-bag-btn"
              className="bag-pill"
              onClick={() => setShowBagModal(true)}
              title="Torbada qalan hərflərə bax"
            >
              <span className="bag-pill__count">{gameState.bag.length}</span>
              <span className="bag-pill__label">Torba</span>
            </button>

            <div
              className={`score-card ${gameState.currentPlayerIndex === 1 && gameState.status === 'playing' ? 'score-card--active' : ''}`}
            >
              <div className="score-card__header">
                <span className="score-card__name">{p1.name}</span>
                {gameState.currentPlayerIndex === 1 && gameState.status === 'playing' && (
                  <span className={`turn-badge ${aiThinking ? 'turn-badge--thinking' : ''}`}>
                    {aiThinking ? 'Düşünür...' : 'Növbə'}
                  </span>
                )}
              </div>
              <div id="player-1-score" className="score-card__points">
                {p1.score}
              </div>
            </div>
          </div>

          {/* Word Root & Meaning Inspector + Move History */}
          <div className="panel-card">
            <h2 className="panel-title">
              <span>
                <BookOpen
                  size={15}
                  style={{ verticalAlign: 'text-bottom', marginRight: 6 }}
                />
                Lüğət və Gediş Tarixçəsi
              </span>
              <span style={{ fontSize: '0.73rem', color: 'var(--walnut-600)', fontWeight: 600 }}>
                Gediş #{gameState.turnNumber}
              </span>
            </h2>

            {inspectedWord ? (
              <div className="inspector-box">
                <div className="inspector-surface">
                  {inspectedWord.surfaceUpper}
                  <span className="inspector-pos">{inspectedWord.posAz}</span>
                </div>
                <div className="inspector-meta">
                  Kök söz: <strong>{inspectedWord.rootLower}</strong>
                  {inspectedWord.gloss ? ` — ${inspectedWord.gloss}` : ''}
                </div>
              </div>
            ) : (
              <div className="inspector-box" style={{ color: 'var(--walnut-600)', fontSize: '0.79rem' }}>
                Oynanılmış istənilən sözün kökünü və mənasını görmək üçün tarixçədə və ya taxtada üzərinə toxunun.
              </div>
            )}

            {gameState.moveHistory.length === 0 ? (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--walnut-600)' }}>
                Hələ heç bir gediş edilməyib.
              </p>
            ) : (
              <div className="history-list">
                {[...gameState.moveHistory].reverse().map((entry, idx) => (
                  <div key={`${entry.turnNumber}-${idx}`} className="history-item">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 700, color: 'var(--walnut-600)', fontSize: '0.74rem' }}>
                        {entry.turnNumber}. {entry.playerName}:
                      </span>
                      {entry.type === 'play' &&
                        entry.words?.map((w) => (
                          <button
                            key={`${w.word}-${w.coord}`}
                            className="history-word-btn"
                            onClick={() => {
                              const exp = dict.explainWord(w.word);
                              if (exp) setInspectedWord(exp);
                            }}
                          >
                            {w.word}
                          </button>
                        ))}
                      {entry.type === 'exchange' && (
                        <span style={{ color: 'var(--walnut-600)' }}>
                          {entry.exchangedCount} hərf dəyişdi
                        </span>
                      )}
                      {entry.type === 'pass' && (
                        <span style={{ color: 'var(--walnut-600)' }}>Növbəni ötürdü</span>
                      )}
                    </div>
                    {entry.scoreDelta > 0 && (
                      <span className="history-pts">+{entry.scoreDelta}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </aside>
      </main>

      {/* Modals */}
      {pendingBlank && (
        <BlankPickerModal
          onSelect={(letter) => {
            const target = pendingBlank;
            setPendingBlank(null);
            placeTileAt(target.tile, target.row, target.col, target.advanceCursor, letter);
          }}
          onCancel={() => setPendingBlank(null)}
        />
      )}

      {showExchangeModal && activePlayer && (
        <ExchangeModal
          rack={activePlayer.rack}
          bagCount={gameState.bag.length}
          onConfirm={handleConfirmExchange}
          onCancel={() => setShowExchangeModal(false)}
        />
      )}

      {showBagModal && (
        <TileBagModal
          state={gameState}
          viewerPlayerIndex={viewerIdx}
          onClose={() => setShowBagModal(false)}
        />
      )}

      {showNewGameModal && (
        <NewGameModal
          initialDifficulty={prefs.defaultDifficulty}
          canCancel={true}
          onStart={handleStartNewGame}
          onCancel={() => setShowNewGameModal(false)}
        />
      )}

      {showHintsModal && (
        <HintsModal
          hints={hints}
          loading={hintsLoading}
          onApplyHint={handleApplyHintToBoard}
          onClose={() => setShowHintsModal(false)}
        />
      )}

      {showStatsModal && (
        <StatsModal stats={stats} onClose={() => setShowStatsModal(false)} />
      )}

      {showRulesModal && <RulesModal onClose={() => setShowRulesModal(false)} />}

      {showEndgameModal && (
        <EndgameModal
          state={gameState}
          onNewGame={() => setShowNewGameModal(true)}
          onClose={() => setDismissedEndgameId(gameState.gameId)}
        />
      )}
    </div>
  );
}

export default App;
