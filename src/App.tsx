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
  reorderPlayerRack,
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
  advanceDirection: 'H' | 'V' | null;
}

interface InspectedCellOption {
  axis: 'H' | 'V';
  explanation: WordExplanation;
}

function localizeBootErrorAz(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (
    /failed to fetch|networkerror|load failed|fetch/i.test(raw) ||
    (typeof navigator !== 'undefined' && navigator.onLine === false)
  ) {
    return 'İnternet bağlantısı yoxdur və lüğət hələ keşlənməyib. Zəhmət olmasa bağlantını yoxlayıb yenidən cəhd edin.';
  }
  if (/HTTP\s+\d+/i.test(raw) && raw.includes('Lüğət')) {
    return raw;
  }
  return 'Lüğət yüklənərkən xəta baş verdi. Zəhmət olmasa səhifəni yeniləyin.';
}

export function App() {
  const [dict, setDict] = useState<AzDictionary | null>(null);
  const [loadingError, setLoadingError] = useState<string | null>(null);
  const [gameState, setGameState] = useState<GameState | null>(null);

  // Current turn local UI states
  const [drafts, setDrafts] = useState<DraftPlacement[]>([]);
  const [selectedRackTileId, setSelectedRackTileId] = useState<string | null>(null);
  const [cursor, setCursor] = useState<CursorState | null>({
    row: CENTER_COORD,
    col: CENTER_COORD,
    direction: 'H',
  });
  const [pendingBlank, setPendingBlank] = useState<PendingBlankTarget | null>(null);

  // Modals & UI panels
  const [showNewGameModal, setShowNewGameModal] = useState(false);
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [showBagModal, setShowBagModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [showHintsModal, setShowHintsModal] = useState(false);

  const [hints, setHints] = useState<GeneratedMove[]>([]);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [inspectedWord, setInspectedWord] = useState<WordExplanation | null>(null);
  const [inspectedCellOptions, setInspectedCellOptions] = useState<InspectedCellOption[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [stats, setStats] = useState<PlayerStats>(DEFAULT_STATS);
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFS);

  const workerRef = useRef<Worker | null>(null);
  const reqSeqRef = useRef(1);
  const recordedEndgameRef = useRef<string | null>(null);
  const lastInspectedCellRef = useRef<{ row: number; col: number; index: number } | null>(null);
  const preferredDirectionRef = useRef<'H' | 'V'>('H');
  const exchangeStashRef = useRef<{
    drafts: DraftPlacement[];
    cursor: CursorState | null;
  } | null>(null);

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

        let initial =
          savedGame ??
          createInitialGame({
            mode: 'vs_ai',
            aiDifficulty: savedPrefs.defaultDifficulty,
          });

        // Ensure legacy saved pass_and_play games always protect active rack on reload
        if (
          savedGame &&
          savedGame.mode === 'pass_and_play' &&
          savedGame.status === 'playing' &&
          savedGame.passCurtainOpen === undefined
        ) {
          initial = { ...savedGame, passCurtainOpen: true };
        }

        setGameState(initial);
        if (!isBoardEmpty(initial.board)) {
          setCursor(null);
        }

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
          setLoadingError(localizeBootErrorAz(err));
        }
      }
    }

    boot();
    return () => {
      cancelled = true;
      workerRef.current?.terminate();
    };
  }, []);

  const activePlayer = gameState ? gameState.players[gameState.currentPlayerIndex] : null;
  const usedDraftIds = useMemo(() => new Set(drafts.map((d) => d.tile.id)), [drafts]);

  const passCurtainOpen = Boolean(
    gameState &&
      gameState.mode === 'pass_and_play' &&
      gameState.status === 'playing' &&
      gameState.passCurtainOpen,
  );

  const visibleRackTiles = useMemo(() => {
    if (!activePlayer || activePlayer.isAi) {
      return gameState?.players[0]?.rack ?? [];
    }
    return activePlayer.rack.filter((t) => !usedDraftIds.has(t.id));
  }, [activePlayer, gameState, usedDraftIds]);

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

  // Live pre-submit evaluation (before pressing Oyna)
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

  const commitNextState = useCallback(
    (nextState: GameState, playBingoCheck?: number) => {
      setGameState(nextState);
      setDrafts([]);
      setSelectedRackTileId(null);
      saveActiveGame(nextState);

      if (dict && nextState.moveHistory.length > 0) {
        const lastEntry = nextState.moveHistory[nextState.moveHistory.length - 1];
        if (lastEntry.type === 'play' && lastEntry.words && lastEntry.words.length > 0) {
          const exp = dict.explainWord(lastEntry.words[0].word);
          if (exp) {
            setInspectedWord(exp);
            setInspectedCellOptions([]);
          }
        }
      }

      if (playBingoCheck !== undefined) {
        soundFX.playWordSuccess(playBingoCheck > 0);
      }

      if (
        nextState.status === 'finished' &&
        nextState.mode === 'vs_ai' &&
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

  const advanceCursorFrom = useCallback(
    (
      row: number,
      col: number,
      direction: 'H' | 'V',
      nextDrafts: readonly DraftPlacement[],
    ) => {
      if (!gameState) return;
      preferredDirectionRef.current = direction;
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
    (
      tile: RackTile,
      row: number,
      col: number,
      advanceDirection: 'H' | 'V' | null,
      explicitLetter?: AzLetter,
    ) => {
      if (!gameState || gameState.board[row][col] !== null) return;
      if (drafts.some((d) => d.row === row && d.col === col)) return;

      if (tile.isBlank && !explicitLetter) {
        setPendingBlank({ tile, row, col, advanceDirection });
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

      if (advanceDirection !== null) {
        advanceCursorFrom(row, col, advanceDirection, nextDrafts);
      }
    },
    [gameState, drafts, advanceCursorFrom],
  );

  const handleCellClick = useCallback(
    (row: number, col: number) => {
      if (!canHumanInteract || !activePlayer) return;

      if (selectedRackTileId) {
        const tile = activePlayer.rack.find((t) => t.id === selectedRackTileId);
        if (tile && !usedDraftIds.has(tile.id)) {
          const dir = cursor?.direction ?? preferredDirectionRef.current;
          placeTileAt(tile, row, col, dir);
          return;
        }
      }

      soundFX.playTileTap();
      setCursor((prev) => {
        const nextDir: 'H' | 'V' =
          prev && prev.row === row && prev.col === col
            ? prev.direction === 'H'
              ? 'V'
              : 'H'
            : (prev?.direction ?? preferredDirectionRef.current);
        preferredDirectionRef.current = nextDir;
        return { row, col, direction: nextDir };
      });
    },
    [canHumanInteract, activePlayer, selectedRackTileId, usedDraftIds, cursor, placeTileAt],
  );

  const handleRackTileClick = useCallback(
    (tile: RackTile) => {
      if (!canHumanInteract || !gameState) return;
      soundFX.playTileTap();

      if (
        cursor &&
        selectedRackTileId === null &&
        gameState.board[cursor.row][cursor.col] === null &&
        !drafts.some((d) => d.row === cursor.row && d.col === cursor.col)
      ) {
        placeTileAt(tile, cursor.row, cursor.col, cursor.direction);
        return;
      }

      setSelectedRackTileId((prev) => (prev === tile.id ? null : tile.id));
    },
    [canHumanInteract, gameState, cursor, selectedRackTileId, drafts, placeTileAt],
  );

  const handleRecallDraftAt = useCallback((row: number, col: number) => {
    soundFX.playTileTap();
    setDrafts((prev) => prev.filter((d) => !(d.row === row && d.col === col)));
    setCursor((prev) => ({
      row,
      col,
      direction: prev?.direction ?? preferredDirectionRef.current,
    }));
  }, []);

  const handleRecallAllDrafts = useCallback(() => {
    if (drafts.length === 0) return;
    soundFX.playTileTap();
    setDrafts([]);
    setSelectedRackTileId(null);
    if (gameState && isBoardEmpty(gameState.board)) {
      setCursor({
        row: CENTER_COORD,
        col: CENTER_COORD,
        direction: preferredDirectionRef.current,
      });
    }
  }, [drafts.length, gameState]);

  const handleShuffleRack = useCallback(() => {
    if (!gameState || !activePlayer) return;
    const targetIdx: 0 | 1 = activePlayer.isAi ? 0 : gameState.currentPlayerIndex;
    soundFX.playTileTap();
    const visibleIds = visibleRackTiles.map((t) => t.id);
    const rng = createRng(Date.now());
    for (let i = visibleIds.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = visibleIds[i];
      visibleIds[i] = visibleIds[j];
      visibleIds[j] = tmp;
    }
    const draftedIds = drafts.map((d) => d.tile.id);
    const reordered = reorderPlayerRack(gameState, targetIdx, [...visibleIds, ...draftedIds]);
    setGameState(reordered);
    saveActiveGame(reordered);
  }, [gameState, activePlayer, visibleRackTiles, drafts]);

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
      if (isBoardEmpty(res.state.board)) {
        setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
      }
      soundFX.playTileTap();
      commitNextState(res.state);
    }
  }, [dict, gameState, canHumanInteract, commitNextState]);

  const handleOpenExchangeModal = useCallback(() => {
    if (!canHumanInteract) return;
    exchangeStashRef.current = { drafts, cursor };
    if (drafts.length > 0) {
      setDrafts([]);
    }
    setSelectedRackTileId(null);
    setShowExchangeModal(true);
  }, [canHumanInteract, drafts, cursor]);

  const handleCancelExchangeModal = useCallback(() => {
    setShowExchangeModal(false);
    const stash = exchangeStashRef.current;
    exchangeStashRef.current = null;
    if (stash && stash.drafts.length > 0) {
      setDrafts(stash.drafts);
      setCursor(stash.cursor);
    }
  }, []);

  const handleConfirmExchange = useCallback(
    (tileIds: string[]) => {
      if (!dict || !gameState || !canHumanInteract) return;
      exchangeStashRef.current = null;
      setShowExchangeModal(false);
      setDrafts([]);
      const res = applyAction(gameState, { type: 'EXCHANGE_TILES', tileIds }, dict);
      if (res.ok) {
        if (isBoardEmpty(res.state.board)) {
          setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
        }
        soundFX.playTilePlace();
        commitNextState(res.state);
      } else if (res.errorAz) {
        showToast(res.errorAz);
      }
    },
    [dict, gameState, canHumanInteract, commitNextState, showToast],
  );

  // Opening Hints keeps current board drafts intact unless user clicks "Taxtaya düz" (BUG-07)
  const handleOpenHints = useCallback(() => {
    if (!dict || !gameState || !canHumanInteract) return;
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
      setSelectedRackTileId(null);
      setShowHintsModal(false);
      soundFX.playTilePlace();
    },
    [activePlayer],
  );

  // Extract both Horizontal and Vertical words at (row, col) and cycle on repeat click (BUG-12)
  const handleInspectCommittedCell = useCallback(
    (row: number, col: number) => {
      if (!dict || !gameState) return;
      const b = gameState.board;
      if (!b[row][col]) return;

      const options: InspectedCellOption[] = [];

      let c0 = col;
      while (c0 > 0 && b[row][c0 - 1] !== null) c0--;
      let c1 = col;
      while (c1 + 1 < BOARD_SIZE && b[row][c1 + 1] !== null) c1++;
      if (c1 - c0 + 1 >= 2) {
        let hStr = '';
        for (let c = c0; c <= c1; c++) hStr += b[row][c]!.letter;
        const hExp = dict.explainWord(hStr);
        if (hExp) options.push({ axis: 'H', explanation: hExp });
      }

      let r0 = row;
      while (r0 > 0 && b[r0 - 1][col] !== null) r0--;
      let r1 = row;
      while (r1 + 1 < BOARD_SIZE && b[r1 + 1][col] !== null) r1++;
      if (r1 - r0 + 1 >= 2) {
        let vStr = '';
        for (let r = r0; r <= r1; r++) vStr += b[r][col]!.letter;
        const vExp = dict.explainWord(vStr);
        if (vExp && (!options[0] || options[0].explanation.surfaceUpper !== vExp.surfaceUpper)) {
          options.push({ axis: 'V', explanation: vExp });
        }
      }

      if (options.length === 0) return;

      const prev = lastInspectedCellRef.current;
      let pickIdx = 0;
      if (prev && prev.row === row && prev.col === col && options.length > 1) {
        pickIdx = (prev.index + 1) % options.length;
      }
      lastInspectedCellRef.current = { row, col, index: pickIdx };

      soundFX.playTileTap();
      setInspectedWord(options[pickIdx].explanation);
      setInspectedCellOptions(options.length > 1 ? options : []);
    },
    [dict, gameState],
  );

  const handleToggleZoom = useCallback(() => {
    setZoomed((prev) => {
      const next = !prev;
      if (next) {
        window.requestAnimationFrame(() => {
          const vp = document.getElementById('scrabble-board-viewport');
          const focusRow = cursor?.row ?? CENTER_COORD;
          const focusCol = cursor?.col ?? CENTER_COORD;
          const targetCell = document.getElementById(`cell-${focusRow}-${focusCol}`);
          if (vp && targetCell) {
            const left =
              targetCell.offsetLeft - vp.clientWidth / 2 + targetCell.clientWidth / 2;
            const top =
              targetCell.offsetTop - vp.clientHeight / 2 + targetCell.clientHeight / 2;
            vp.scrollTo({ left: Math.max(0, left), top: Math.max(0, top) });
          }
        });
      }
      return next;
    });
  }, [cursor]);

  const showEndgameModal = Boolean(
    gameState &&
      gameState.status === 'finished' &&
      !gameState.endgameDismissed &&
      !showNewGameModal,
  );

  // Desktop physical keyboard support (BUG-03 fixed: Enter always prevented when drafts > 0)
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
        showHintsModal ||
        showEndgameModal
      ) {
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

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
            direction: prev?.direction ?? preferredDirectionRef.current,
          }));
          soundFX.playTileTap();
        }
        return;
      }

      if (e.key === 'Enter' && drafts.length > 0) {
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
          if (document.activeElement instanceof HTMLButtonElement) {
            document.activeElement.blur();
          }
          placeTileAt(exactTile, cursor.row, cursor.col, cursor.direction);
          return;
        }
        const blankTile = available.find((t) => t.isBlank);
        if (blankTile) {
          e.preventDefault();
          if (document.activeElement instanceof HTMLButtonElement) {
            document.activeElement.blur();
          }
          placeTileAt(blankTile, cursor.row, cursor.col, cursor.direction, up);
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
    showEndgameModal,
    drafts,
    cursor,
    usedDraftIds,
    placeTileAt,
    handleRecallAllDrafts,
    handlePlaySubmit,
  ]);

  const handleStartNewGame = useCallback(
    (opts: {
      mode: GameMode;
      aiDifficulty: AiDifficulty;
      playerName?: string;
      secondPlayerName?: string;
    }) => {
      const nextPrefs: UserPreferences = {
        ...prefs,
        defaultDifficulty: opts.aiDifficulty,
      };
      setPrefs(nextPrefs);
      savePreferences(nextPrefs);

      const fresh = createInitialGame({
        mode: opts.mode,
        aiDifficulty: opts.aiDifficulty,
        playerName: opts.playerName,
        secondPlayerName: opts.secondPlayerName,
      });
      recordedEndgameRef.current = null;
      exchangeStashRef.current = null;
      preferredDirectionRef.current = 'H';
      setShowNewGameModal(false);
      setInspectedWord(null);
      setInspectedCellOptions([]);
      setDrafts([]);
      setSelectedRackTileId(null);
      setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
      setGameState(fresh);
      saveActiveGame(fresh);
      soundFX.playTilePlace();
    },
    [prefs],
  );

  const handleRevealPassCurtain = useCallback(() => {
    if (!gameState) return;
    const updated: GameState = { ...gameState, passCurtainOpen: false };
    setGameState(updated);
    saveActiveGame(updated);
    soundFX.playTileTap();
  }, [gameState]);

  const handleDismissEndgameModal = useCallback(() => {
    if (!gameState) return;
    const updated: GameState = { ...gameState, endgameDismissed: true };
    setGameState(updated);
    saveActiveGame(updated);
  }, [gameState]);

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
    : passCurtainOpen
      ? `Növbə: ${activePlayer?.name} — davam etmək üçün rəfi açın`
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

  return (
    <div className="app-shell">
      {/* Header */}
      <header className="topbar">
        <div className="brand-group">
          <div className="brand-tile" aria-hidden="true">
            Ə<span>1</span>
          </div>
          <div className="brand-text">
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
            onClick={handleToggleZoom}
            title={zoomed ? 'Kiçilt' : 'Taxtanı böyüt'}
            aria-pressed={zoomed}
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
            aria-label={prefs.soundEnabled ? 'Səsi bağla' : 'Səsi aç'}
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

      {/* Main Workspace (Grid Areas place Scoreboard above Board on <=1024px and in right sidebar on Desktop) */}
      <main className="game-workspace">
        {/* Scoreboard */}
        <section className="scoreboard" aria-label="Xal cədvəli">
          <div
            className={`score-card ${gameState.currentPlayerIndex === 0 && gameState.status === 'playing' ? 'score-card--active' : ''}`}
          >
            <div className="score-card__header">
              <span className="score-card__name">{p0.name}</span>
              {gameState.currentPlayerIndex === 0 && gameState.status === 'playing' && (
                <span className="turn-badge">
                  {gameState.mode === 'vs_ai' ? 'Sizin növbə' : 'Növbə'}
                </span>
              )}
            </div>
            <div id="player-0-score" className="score-card__points">
              {p0.score}
            </div>
          </div>

          <button
            id="open-bag-btn"
            className="bag-pill"
            disabled={passCurtainOpen}
            onClick={() => setShowBagModal(true)}
            title={
              passCurtainOpen
                ? 'Əvvəlcə növbə pərdəsini açın'
                : 'Torbada qalan hərflərə bax'
            }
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
        </section>

        {/* Board + Player Tray */}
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
              if (tile) placeTileAt(tile, r, c, null);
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

            {passCurtainOpen ? (
              <div className="rack-stand">
                <button
                  id="reveal-rack-btn"
                  className="btn-play"
                  onClick={handleRevealPassCurtain}
                >
                  Növbə: {activePlayer?.name} — Rəfi Göstər
                </button>
              </div>
            ) : (
              <div className="rack-stand" role="region" aria-label="Hərf daşları rəfi">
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
                  key="recall"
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
                  key="shuffle"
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
                onClick={handleOpenExchangeModal}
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

        {/* Word Root & Meaning Inspector + Move History */}
        <aside className="history-panel">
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
                {inspectedCellOptions.length > 1 && (
                  <div className="inspector-cross-row">
                    {inspectedCellOptions.map((opt) => {
                      const active =
                        opt.explanation.surfaceUpper === inspectedWord.surfaceUpper;
                      return (
                        <button
                          key={`${opt.axis}-${opt.explanation.surfaceUpper}`}
                          className={`inspector-cross-pill ${active ? 'inspector-cross-pill--active' : ''}`}
                          onClick={() => setInspectedWord(opt.explanation)}
                        >
                          {opt.axis === 'H' ? 'Üfüqi →' : 'Şaquli ↓'}:{' '}
                          {opt.explanation.surfaceUpper}
                        </button>
                      );
                    })}
                  </div>
                )}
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
              <div
                className="inspector-box"
                style={{ color: 'var(--walnut-600)', fontSize: '0.79rem' }}
              >
                Oynanılmış istənilən sözün kökünü və izahını görmək üçün tarixçədə və ya taxtada
                üzərinə toxunun.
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
                              if (exp) {
                                setInspectedWord(exp);
                                setInspectedCellOptions([]);
                              }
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
            placeTileAt(
              target.tile,
              target.row,
              target.col,
              target.advanceDirection,
              letter,
            );
          }}
          onCancel={() => setPendingBlank(null)}
        />
      )}

      {showExchangeModal && activePlayer && (
        <ExchangeModal
          rack={activePlayer.rack}
          bagCount={gameState.bag.length}
          onConfirm={handleConfirmExchange}
          onCancel={handleCancelExchangeModal}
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
          onClose={handleDismissEndgameModal}
        />
      )}
    </div>
  );
}

export default App;
