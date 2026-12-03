import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Copy,
  Flag,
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
import {
  isValidRoomCode,
  normalizeRoomCode,
  type RoomPhase,
  type ServerMessage,
} from './core/protocol';
import { reconcileRackOrder, type PlayerScopedGameState } from './core/redaction';
import type { AiWorkerRequest, AiWorkerResponse } from './ai/ai.worker';
import type { GeneratedMove } from './ai/movegen';
import { chooseAiAction, getPlayerHints } from './ai/evaluator';
import {
  OnlineRoomSocket,
  createOnlineRoom,
  type ConnectionState,
} from './online/onlineClient';
import {
  DEFAULT_ONLINE_STATS,
  DEFAULT_PREFS,
  DEFAULT_STATS,
  clearOnlineSession,
  loadActiveGame,
  loadOnlineSession,
  loadOnlineStats,
  loadPlayerStats,
  loadPreferences,
  recordCompletedGame,
  recordCompletedOnlineGame,
  saveActiveGame,
  saveOnlineSession,
  savePreferences,
  type OnlinePlayerStats,
  type OnlineSessionRecord,
  type PlayerStats,
  type UserPreferences,
} from './session/gameStorage';
import { BoardGrid, type CursorState } from './ui/components/BoardGrid';
import {
  BlankPickerModal,
  EndgameModal,
  ExchangeModal,
  HintsModal,
  JoinInviteModal,
  NewGameModal,
  ResignConfirmModal,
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

interface OnlineActiveState {
  roomCode: string;
  seatIndex: 0 | 1;
  playerId: string;
  playerToken: string;
  playerName: string;
  hostName: string;
  guestName: string | null;
  roomPhase: RoomPhase;
  connectionState: ConnectionState;
  connectedSeats: [boolean, boolean];
  scopedState: PlayerScopedGameState | null;
  rackOrderIds: string[];
  rematchVotes: [boolean, boolean];
  actionPending: boolean;
  endgameDismissed: boolean;
}

const ONLINE_SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function clearRoomQueryParam(): void {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (url.searchParams.has('room')) {
    url.searchParams.delete('room');
    const clean = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, '', clean);
  }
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
  const [onlineSession, setOnlineSession] = useState<OnlineActiveState | null>(null);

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
  const [newGameInitialTab, setNewGameInitialTab] = useState<GameMode>('vs_ai');
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [showBagModal, setShowBagModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [showStatsModal, setShowStatsModal] = useState(false);
  const [showHintsModal, setShowHintsModal] = useState(false);
  const [showResignModal, setShowResignModal] = useState(false);

  // Online lobby / invite UI states
  const [inviteRoomCode, setInviteRoomCode] = useState<string | null>(null);
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineModalError, setOnlineModalError] = useState<string | null>(null);
  const [inviteErrorAz, setInviteErrorAz] = useState<string | null>(null);

  const [hints, setHints] = useState<GeneratedMove[]>([]);
  const [hintsLoading, setHintsLoading] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [inspectedWord, setInspectedWord] = useState<WordExplanation | null>(null);
  const [inspectedCellOptions, setInspectedCellOptions] = useState<InspectedCellOption[]>([]);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [stats, setStats] = useState<PlayerStats>(DEFAULT_STATS);
  const [onlineStats, setOnlineStats] = useState<OnlinePlayerStats>(DEFAULT_ONLINE_STATS);
  const [prefs, setPrefs] = useState<UserPreferences>(DEFAULT_PREFS);

  const workerRef = useRef<Worker | null>(null);
  const onlineSocketRef = useRef<OnlineRoomSocket | null>(null);
  const dictRef = useRef<AzDictionary | null>(null);
  const inviteRoomRef = useRef<string | null>(null);
  const showNewGameRef = useRef(false);
  const reqSeqRef = useRef(1);
  const recordedEndgameRef = useRef<string | null>(null);
  const recordedOnlineEndgameRef = useRef<string | null>(null);
  const lastInspectedCellRef = useRef<{ row: number; col: number; index: number } | null>(null);
  const preferredDirectionRef = useRef<'H' | 'V'>('H');
  const exchangeStashRef = useRef<{
    drafts: DraftPlacement[];
    cursor: CursorState | null;
  } | null>(null);

  useEffect(() => {
    dictRef.current = dict;
  }, [dict]);

  useEffect(() => {
    inviteRoomRef.current = inviteRoomCode;
  }, [inviteRoomCode]);

  useEffect(() => {
    showNewGameRef.current = showNewGameModal;
  }, [showNewGameModal]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 3400);
  }, []);

  const persistOnlineSnapshot = useCallback((next: OnlineActiveState) => {
    if (!next.playerToken) return;
    const record: OnlineSessionRecord = {
      roomCode: next.roomCode,
      playerToken: next.playerToken,
      seatIndex: next.seatIndex,
      playerId: next.playerId,
      playerName: next.playerName,
      hostName: next.hostName,
      guestName: next.guestName,
      roomPhase: next.roomPhase,
      lastScopedState: next.scopedState,
      rackOrderIds: next.rackOrderIds,
      endgameDismissed: next.endgameDismissed,
      updatedAt: Date.now(),
    };
    saveOnlineSession(record);
  }, []);

  const connectOnlineSocket = useCallback(
    (opts: {
      roomCode: string;
      playerName: string;
      playerToken?: string;
      initialSeedState?: OnlineActiveState;
    }) => {
      onlineSocketRef.current?.dispose();
      onlineSocketRef.current = null;

      if (opts.initialSeedState) {
        setOnlineSession(opts.initialSeedState);
      }

      try {
        const sock = new OnlineRoomSocket({
          roomCode: opts.roomCode,
          playerName: opts.playerName,
          playerToken: opts.playerToken,
          callbacks: {
            onConnectionStateChange: (connState) => {
              setOnlineSession((prev) =>
                prev && prev.roomCode === opts.roomCode
                  ? { ...prev, connectionState: connState }
                  : prev,
              );
            },
            onServerMessage: (msg: ServerMessage) => {
              if (msg.type === 'WELCOME') {
                setOnlineBusy(false);
                setOnlineModalError(null);
                setInviteErrorAz(null);
                setInviteRoomCode(null);
                clearRoomQueryParam();

                if (msg.roomPhase !== 'waiting') {
                  setShowNewGameModal(false);
                }

                setOnlineSession((prev) => {
                  const updated: OnlineActiveState = {
                    roomCode: msg.roomCode,
                    seatIndex: msg.seatIndex,
                    playerId: msg.playerId,
                    playerToken: msg.playerToken,
                    playerName: opts.playerName,
                    hostName: msg.hostName,
                    guestName: msg.guestName,
                    roomPhase: msg.roomPhase,
                    connectionState: 'connected',
                    connectedSeats: prev?.connectedSeats ?? [true, msg.guestName !== null],
                    scopedState: prev?.roomCode === msg.roomCode ? prev.scopedState : null,
                    rackOrderIds: prev?.roomCode === msg.roomCode ? prev.rackOrderIds : [],
                    rematchVotes: prev?.rematchVotes ?? [false, false],
                    actionPending: false,
                    endgameDismissed: prev?.endgameDismissed ?? false,
                  };
                  persistOnlineSnapshot(updated);
                  return updated;
                });
                return;
              }

              if (msg.type === 'LOBBY_STATE') {
                setOnlineSession((prev) => {
                  if (!prev || prev.roomCode !== msg.roomCode) return prev;
                  const updated: OnlineActiveState = {
                    ...prev,
                    roomPhase: 'waiting',
                    hostName: msg.hostName,
                    guestName: msg.guestName,
                  };
                  persistOnlineSnapshot(updated);
                  return updated;
                });
                return;
              }

              if (msg.type === 'STATE_SYNC') {
                setOnlineBusy(false);
                setShowNewGameModal(false);
                setInviteRoomCode(null);
                clearRoomQueryParam();

                setOnlineSession((prev) => {
                  const prevTurn = prev?.scopedState?.turnNumber;
                  const prevGameId = prev?.scopedState?.gameId;
                  const isNewTurnOrMatch =
                    prevGameId !== msg.state.gameId || prevTurn !== msg.state.turnNumber;

                  if (isNewTurnOrMatch) {
                    setDrafts([]);
                    setSelectedRackTileId(null);
                    setPendingBlank(null);
                    setShowExchangeModal(false);
                    setShowResignModal(false);
                    exchangeStashRef.current = null;

                    if (isBoardEmpty(msg.state.board)) {
                      setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
                    } else {
                      setCursor(null);
                    }

                    const d = dictRef.current;
                    if (d && msg.state.moveHistory.length > 0) {
                      const lastEntry = msg.state.moveHistory[msg.state.moveHistory.length - 1];
                      if (lastEntry.type === 'play' && lastEntry.words && lastEntry.words.length > 0) {
                        const exp = d.explainWord(lastEntry.words[0].word);
                        if (exp) {
                          setInspectedWord(exp);
                          setInspectedCellOptions([]);
                        }
                        if (prevTurn !== undefined) {
                          soundFX.playWordSuccess((lastEntry.bingoBonus ?? 0) > 0);
                        }
                      } else if (prevTurn !== undefined) {
                        soundFX.playTileTap();
                      }
                    } else if (prevGameId && prevGameId !== msg.state.gameId) {
                      setInspectedWord(null);
                      setInspectedCellOptions([]);
                      soundFX.playTilePlace();
                    }
                  }

                  const reconciledOrder = reconcileRackOrder(
                    msg.state.myRack,
                    prev?.rackOrderIds ?? [],
                  ).map((t) => t.id);

                  const nextPhase: RoomPhase =
                    msg.state.status === 'finished' ? 'finished' : 'playing';

                  const updated: OnlineActiveState = {
                    roomCode: msg.state.roomCode,
                    seatIndex: msg.state.myPlayerIndex,
                    playerId: msg.state.players[msg.state.myPlayerIndex].id,
                    playerToken: prev?.playerToken ?? opts.playerToken ?? '',
                    playerName: prev?.playerName ?? opts.playerName,
                    hostName: msg.state.players[0].name,
                    guestName: msg.state.players[1].name,
                    roomPhase: nextPhase,
                    connectionState: 'connected',
                    connectedSeats: msg.connected,
                    scopedState: msg.state,
                    rackOrderIds: reconciledOrder,
                    rematchVotes: msg.rematchVotes,
                    actionPending: false,
                    endgameDismissed:
                      prevGameId === msg.state.gameId ? (prev?.endgameDismissed ?? false) : false,
                  };

                  persistOnlineSnapshot(updated);
                  return updated;
                });

                if (
                  msg.state.status === 'finished' &&
                  recordedOnlineEndgameRef.current !== msg.state.gameId
                ) {
                  recordedOnlineEndgameRef.current = msg.state.gameId;
                  recordCompletedOnlineGame(msg.state).then(setOnlineStats);
                }
                return;
              }

              if (msg.type === 'PRESENCE_UPDATE') {
                setOnlineSession((prev) =>
                  prev ? { ...prev, connectedSeats: msg.connected } : prev,
                );
                return;
              }

              if (msg.type === 'ACTION_ACK') {
                setOnlineSession((prev) =>
                  prev ? { ...prev, actionPending: false } : prev,
                );
                return;
              }

              if (msg.type === 'ACTION_REJECTED') {
                soundFX.playInvalid();
                showToast(msg.errorAz);
                setOnlineSession((prev) =>
                  prev
                    ? {
                        ...prev,
                        actionPending: false,
                        scopedState: msg.state,
                      }
                    : prev,
                );
                return;
              }

              if (msg.type === 'REMATCH_STATUS') {
                setOnlineSession((prev) =>
                  prev ? { ...prev, rematchVotes: msg.votes } : prev,
                );
                return;
              }

              if (msg.type === 'ROOM_CLOSED') {
                onlineSocketRef.current?.dispose();
                onlineSocketRef.current = null;
                clearOnlineSession();
                setOnlineSession(null);
                setOnlineBusy(false);
                setShowNewGameModal(false);
                showToast(msg.reasonAz);
                return;
              }

              if (msg.type === 'ERROR') {
                setOnlineBusy(false);
                if (inviteRoomRef.current) {
                  setInviteErrorAz(msg.messageAz);
                  if (msg.fatal) {
                    onlineSocketRef.current?.dispose();
                    onlineSocketRef.current = null;
                  }
                  return;
                }

                if (showNewGameRef.current) {
                  setOnlineModalError(msg.messageAz);
                  if (msg.fatal) {
                    onlineSocketRef.current?.dispose();
                    onlineSocketRef.current = null;
                    clearOnlineSession();
                    setOnlineSession(null);
                  }
                  return;
                }

                if (msg.fatal) {
                  onlineSocketRef.current?.dispose();
                  onlineSocketRef.current = null;
                  clearOnlineSession();
                  setOnlineSession(null);
                } else {
                  setOnlineSession((prev) =>
                    prev ? { ...prev, actionPending: false } : prev,
                  );
                }
                showToast(msg.messageAz);
              }
            },
          },
        });

        onlineSocketRef.current = sock;
      } catch (err) {
        setOnlineBusy(false);
        const msgAz =
          err instanceof Error
            ? err.message
            : 'Onlayn serverlə bağlantı qurmaq mümkün olmadı.';
        if (inviteRoomRef.current) {
          setInviteErrorAz(msgAz);
        } else {
          setOnlineModalError(msgAz);
        }
      }
    },
    [persistOnlineSnapshot, showToast],
  );

  // Initialize dictionary, Web Worker, preferences, stats, local game, and online session/invite
  useEffect(() => {
    let cancelled = false;

    async function boot() {
      try {
        const [
          savedPrefs,
          savedStats,
          savedOnlineStats,
          savedGame,
          savedOnline,
          lexRes,
        ] = await Promise.all([
          loadPreferences(),
          loadPlayerStats(),
          loadOnlineStats(),
          loadActiveGame(),
          loadOnlineSession(),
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

        dictRef.current = compiledDict;
        setPrefs(savedPrefs);
        soundFX.enabled = savedPrefs.soundEnabled;
        setStats(savedStats);
        setOnlineStats(savedOnlineStats);
        setDict(compiledDict);

        let initial =
          savedGame ??
          createInitialGame({
            mode: 'vs_ai',
            aiDifficulty: savedPrefs.defaultDifficulty,
          });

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

        // Check URL `?room=XXXXXX` invite parameter or resume active online session
        const rawRoomParam = new URLSearchParams(window.location.search).get('room');
        const normalizedUrlRoom = rawRoomParam ? normalizeRoomCode(rawRoomParam) : null;

        const validSavedOnline =
          savedOnline &&
          Date.now() - savedOnline.updatedAt < ONLINE_SESSION_MAX_AGE_MS
            ? savedOnline
            : null;
        if (savedOnline && !validSavedOnline) {
          clearOnlineSession();
        }

        if (normalizedUrlRoom && isValidRoomCode(normalizedUrlRoom)) {
          if (validSavedOnline && validSavedOnline.roomCode === normalizedUrlRoom) {
            clearRoomQueryParam();
            const restored: OnlineActiveState = {
              roomCode: validSavedOnline.roomCode,
              seatIndex: validSavedOnline.seatIndex,
              playerId: validSavedOnline.playerId,
              playerToken: validSavedOnline.playerToken,
              playerName: validSavedOnline.playerName,
              hostName: validSavedOnline.hostName,
              guestName: validSavedOnline.guestName,
              roomPhase: validSavedOnline.roomPhase,
              connectionState: 'connecting',
              connectedSeats: [true, validSavedOnline.guestName !== null],
              scopedState: validSavedOnline.lastScopedState,
              rackOrderIds: validSavedOnline.rackOrderIds ?? [],
              rematchVotes: [false, false],
              actionPending: false,
              endgameDismissed: validSavedOnline.endgameDismissed ?? false,
            };
            if (restored.roomPhase === 'waiting') {
              setNewGameInitialTab('online');
              setShowNewGameModal(true);
            }
            connectOnlineSocket({
              roomCode: restored.roomCode,
              playerName: restored.playerName,
              playerToken: restored.playerToken,
              initialSeedState: restored,
            });
          } else {
            setInviteRoomCode(normalizedUrlRoom);
          }
        } else if (rawRoomParam) {
          clearRoomQueryParam();
          showToast('Dəvət linkindəki otaq kodu yanlışdır.');
        } else if (validSavedOnline) {
          const restored: OnlineActiveState = {
            roomCode: validSavedOnline.roomCode,
            seatIndex: validSavedOnline.seatIndex,
            playerId: validSavedOnline.playerId,
            playerName: validSavedOnline.playerName,
            playerToken: validSavedOnline.playerToken,
            hostName: validSavedOnline.hostName,
            guestName: validSavedOnline.guestName,
            roomPhase: validSavedOnline.roomPhase,
            connectionState: 'connecting',
            connectedSeats: [true, validSavedOnline.guestName !== null],
            scopedState: validSavedOnline.lastScopedState,
            rackOrderIds: validSavedOnline.rackOrderIds ?? [],
            rematchVotes: [false, false],
            actionPending: false,
            endgameDismissed: validSavedOnline.endgameDismissed ?? false,
          };
          if (restored.roomPhase === 'waiting') {
            setNewGameInitialTab('online');
            setShowNewGameModal(true);
          } else if (restored.scopedState && !isBoardEmpty(restored.scopedState.board)) {
            setCursor(null);
          } else {
            setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
          }
          connectOnlineSocket({
            roomCode: restored.roomCode,
            playerName: restored.playerName,
            playerToken: restored.playerToken,
            initialSeedState: restored,
          });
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
      onlineSocketRef.current?.dispose();
    };
  }, [connectOnlineSocket, showToast]);

  const isOnlineMatch = Boolean(
    onlineSession &&
      onlineSession.scopedState &&
      onlineSession.roomPhase !== 'waiting',
  );
  const onlineScoped = isOnlineMatch ? onlineSession!.scopedState! : null;

  const activeBoard = onlineScoped ? onlineScoped.board : gameState?.board ?? null;
  const activeBagCount = onlineScoped ? onlineScoped.bagCount : (gameState?.bag.length ?? 0);
  const activeTurnNumber = onlineScoped ? onlineScoped.turnNumber : (gameState?.turnNumber ?? 1);
  const activeMoveHistory = onlineScoped
    ? onlineScoped.moveHistory
    : (gameState?.moveHistory ?? []);
  const activeLastMoveCoords = onlineScoped
    ? onlineScoped.lastMoveCoords
    : (gameState?.lastMoveCoords ?? []);
  const activeStatus = onlineScoped ? onlineScoped.status : (gameState?.status ?? 'playing');

  const localActivePlayer = gameState ? gameState.players[gameState.currentPlayerIndex] : null;

  const myOrderedOnlineRack = useMemo(() => {
    if (!onlineScoped || !onlineSession) return [];
    return reconcileRackOrder(onlineScoped.myRack, onlineSession.rackOrderIds);
  }, [onlineScoped, onlineSession]);

  const viewerRack: readonly RackTile[] = useMemo(() => {
    if (onlineScoped) {
      return myOrderedOnlineRack;
    }
    if (!localActivePlayer || localActivePlayer.isAi) {
      return gameState?.players[0]?.rack ?? [];
    }
    return localActivePlayer.rack;
  }, [onlineScoped, myOrderedOnlineRack, localActivePlayer, gameState]);

  const usedDraftIds = useMemo(() => new Set(drafts.map((d) => d.tile.id)), [drafts]);

  const passCurtainOpen = Boolean(
    !isOnlineMatch &&
      gameState &&
      gameState.mode === 'pass_and_play' &&
      gameState.status === 'playing' &&
      gameState.passCurtainOpen,
  );

  const visibleRackTiles = useMemo(
    () => viewerRack.filter((t) => !usedDraftIds.has(t.id)),
    [viewerRack, usedDraftIds],
  );

  const aiThinking = Boolean(
    !isOnlineMatch &&
      dict &&
      gameState &&
      gameState.status === 'playing' &&
      localActivePlayer?.isAi,
  );

  const isMyOnlineTurn = Boolean(
    onlineScoped &&
      onlineScoped.status === 'playing' &&
      onlineScoped.currentPlayerIndex === onlineScoped.myPlayerIndex,
  );

  const canHumanInteract = Boolean(
    dict &&
      (onlineScoped
        ? isMyOnlineTurn &&
          onlineSession?.connectionState === 'connected' &&
          !onlineSession.actionPending
        : gameState &&
          gameState.status === 'playing' &&
          localActivePlayer &&
          !localActivePlayer.isAi &&
          !passCurtainOpen &&
          !aiThinking),
  );

  // Live pre-submit evaluation (zero network round-trip in both local & online modes!)
  const preview = useMemo(() => {
    if (!dict || !activeBoard) {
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
    return previewDraftMove({ board: activeBoard }, drafts, dict);
  }, [dict, activeBoard, drafts]);

  const commitNextLocalState = useCallback(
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

  // Trigger AI turn automatically ONLY when not in an online match
  useEffect(() => {
    if (isOnlineMatch || !dict || !gameState || gameState.status !== 'playing') return;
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
          commitNextLocalState(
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
  }, [isOnlineMatch, dict, gameState, commitNextLocalState]);

  const advanceCursorFrom = useCallback(
    (
      row: number,
      col: number,
      direction: 'H' | 'V',
      nextDrafts: readonly DraftPlacement[],
    ) => {
      if (!activeBoard) return;
      preferredDirectionRef.current = direction;
      const occupiedDrafts = new Set(nextDrafts.map((d) => `${d.row},${d.col}`));
      let nr = row + (direction === 'V' ? 1 : 0);
      let nc = col + (direction === 'H' ? 1 : 0);
      while (nr < BOARD_SIZE && nc < BOARD_SIZE) {
        if (activeBoard[nr][nc] === null && !occupiedDrafts.has(`${nr},${nc}`)) {
          setCursor({ row: nr, col: nc, direction });
          return;
        }
        nr += direction === 'V' ? 1 : 0;
        nc += direction === 'H' ? 1 : 0;
      }
      setCursor(null);
    },
    [activeBoard],
  );

  const placeTileAt = useCallback(
    (
      tile: RackTile,
      row: number,
      col: number,
      advanceDirection: 'H' | 'V' | null,
      explicitLetter?: AzLetter,
    ) => {
      if (!activeBoard || activeBoard[row][col] !== null) return;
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
    [activeBoard, drafts, advanceCursorFrom],
  );

  const handleCellClick = useCallback(
    (row: number, col: number) => {
      if (!canHumanInteract) return;

      if (selectedRackTileId) {
        const tile = viewerRack.find((t) => t.id === selectedRackTileId);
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
    [canHumanInteract, viewerRack, selectedRackTileId, usedDraftIds, cursor, placeTileAt],
  );

  const handleRackTileClick = useCallback(
    (tile: RackTile) => {
      if (!canHumanInteract || !activeBoard) return;
      soundFX.playTileTap();

      if (
        cursor &&
        selectedRackTileId === null &&
        activeBoard[cursor.row][cursor.col] === null &&
        !drafts.some((d) => d.row === cursor.row && d.col === cursor.col)
      ) {
        placeTileAt(tile, cursor.row, cursor.col, cursor.direction);
        return;
      }

      setSelectedRackTileId((prev) => (prev === tile.id ? null : tile.id));
    },
    [canHumanInteract, activeBoard, cursor, selectedRackTileId, drafts, placeTileAt],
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
    if (activeBoard && isBoardEmpty(activeBoard)) {
      setCursor({
        row: CENTER_COORD,
        col: CENTER_COORD,
        direction: preferredDirectionRef.current,
      });
    }
  }, [drafts.length, activeBoard]);

  const handleShuffleRack = useCallback(() => {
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
    const nextOrder = [...visibleIds, ...draftedIds];

    if (onlineScoped && onlineSession) {
      setOnlineSession((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, rackOrderIds: nextOrder };
        persistOnlineSnapshot(updated);
        return updated;
      });
      return;
    }

    if (!gameState || !localActivePlayer) return;
    const targetIdx: 0 | 1 = localActivePlayer.isAi ? 0 : gameState.currentPlayerIndex;
    const reordered = reorderPlayerRack(gameState, targetIdx, nextOrder);
    setGameState(reordered);
    saveActiveGame(reordered);
  }, [
    visibleRackTiles,
    drafts,
    onlineScoped,
    onlineSession,
    persistOnlineSnapshot,
    gameState,
    localActivePlayer,
  ]);

  const handlePlaySubmit = useCallback(() => {
    if (!dict || !canHumanInteract) return;
    if (preview.status !== 'valid') {
      soundFX.playInvalid();
      if (preview.messageAz) showToast(preview.messageAz);
      return;
    }

    const action: GameAction = {
      type: 'PLAY_TILES',
      placements: drafts.map((d) => ({
        tileId: d.tile.id,
        row: d.row,
        col: d.col,
        assignedLetter: d.assignedLetter,
      })),
    };

    if (onlineScoped && onlineSocketRef.current) {
      setOnlineSession((prev) => (prev ? { ...prev, actionPending: true } : prev));
      onlineSocketRef.current.submitAction(action, onlineScoped.turnNumber);
      return;
    }

    if (!gameState) return;
    const res = applyAction(gameState, action, dict);
    if (!res.ok) {
      soundFX.playInvalid();
      showToast(res.errorAz ?? 'Gediş mümkün deyil.');
      return;
    }
    commitNextLocalState(res.state, preview.bingoBonus);
  }, [
    dict,
    canHumanInteract,
    preview,
    drafts,
    onlineScoped,
    gameState,
    commitNextLocalState,
    showToast,
  ]);

  const handlePassTurn = useCallback(() => {
    if (!dict || !canHumanInteract) return;
    setDrafts([]);

    if (onlineScoped && onlineSocketRef.current) {
      setOnlineSession((prev) => (prev ? { ...prev, actionPending: true } : prev));
      onlineSocketRef.current.submitAction({ type: 'PASS_TURN' }, onlineScoped.turnNumber);
      return;
    }

    if (!gameState) return;
    const res = applyAction(gameState, { type: 'PASS_TURN' }, dict);
    if (res.ok) {
      if (isBoardEmpty(res.state.board)) {
        setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
      }
      soundFX.playTileTap();
      commitNextLocalState(res.state);
    }
  }, [dict, canHumanInteract, onlineScoped, gameState, commitNextLocalState]);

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
      if (!dict || !canHumanInteract) return;
      exchangeStashRef.current = null;
      setShowExchangeModal(false);
      setDrafts([]);

      if (onlineScoped && onlineSocketRef.current) {
        setOnlineSession((prev) => (prev ? { ...prev, actionPending: true } : prev));
        onlineSocketRef.current.submitAction(
          { type: 'EXCHANGE_TILES', tileIds },
          onlineScoped.turnNumber,
        );
        return;
      }

      if (!gameState) return;
      const res = applyAction(gameState, { type: 'EXCHANGE_TILES', tileIds }, dict);
      if (res.ok) {
        if (isBoardEmpty(res.state.board)) {
          setCursor({ row: CENTER_COORD, col: CENTER_COORD, direction: 'H' });
        }
        soundFX.playTilePlace();
        commitNextLocalState(res.state);
      } else if (res.errorAz) {
        showToast(res.errorAz);
      }
    },
    [dict, canHumanInteract, onlineScoped, gameState, commitNextLocalState, showToast],
  );

  const handleConfirmResign = useCallback(() => {
    setShowResignModal(false);
    if (!onlineScoped || !onlineSession || !onlineSocketRef.current) return;
    setDrafts([]);
    setOnlineSession((prev) => (prev ? { ...prev, actionPending: true } : prev));
    onlineSocketRef.current.submitAction(
      { type: 'RESIGN', playerId: onlineSession.playerId },
      onlineScoped.turnNumber,
    );
  }, [onlineScoped, onlineSession]);

  // Hints are strictly disabled in online mode for fair competition
  const handleOpenHints = useCallback(() => {
    if (isOnlineMatch || !dict || !gameState || !canHumanInteract) return;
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
  }, [isOnlineMatch, dict, gameState, canHumanInteract]);

  const handleApplyHintToBoard = useCallback(
    (move: GeneratedMove) => {
      if (isOnlineMatch || !localActivePlayer) return;
      const rackMap = new Map(localActivePlayer.rack.map((t) => [t.id, t]));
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
    [isOnlineMatch, localActivePlayer],
  );

  // Extract both Horizontal and Vertical words at (row, col) and cycle on repeat click
  const handleInspectCommittedCell = useCallback(
    (row: number, col: number) => {
      if (!dict || !activeBoard) return;
      const b = activeBoard;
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
    [dict, activeBoard],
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
    !showNewGameModal &&
      !inviteRoomCode &&
      (onlineScoped
        ? onlineScoped.status === 'finished' && !onlineSession?.endgameDismissed
        : gameState && gameState.status === 'finished' && !gameState.endgameDismissed),
  );

  // Desktop physical keyboard support (works identically in local & online turns)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!canHumanInteract || !activeBoard) return;
      if (
        pendingBlank ||
        showNewGameModal ||
        inviteRoomCode ||
        showExchangeModal ||
        showBagModal ||
        showRulesModal ||
        showStatsModal ||
        showHintsModal ||
        showResignModal ||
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
          activeBoard[cursor.row][cursor.col] !== null ||
          drafts.some((d) => d.row === cursor.row && d.col === cursor.col)
        ) {
          return;
        }

        const available = viewerRack.filter((t) => !usedDraftIds.has(t.id));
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
    activeBoard,
    viewerRack,
    pendingBlank,
    showNewGameModal,
    inviteRoomCode,
    showExchangeModal,
    showBagModal,
    showRulesModal,
    showStatsModal,
    showHintsModal,
    showResignModal,
    showEndgameModal,
    drafts,
    cursor,
    usedDraftIds,
    placeTileAt,
    handleRecallAllDrafts,
    handlePlaySubmit,
  ]);

  const handleStartLocalGame = useCallback(
    (opts: {
      mode: 'vs_ai' | 'pass_and_play';
      aiDifficulty: AiDifficulty;
      playerName?: string;
      secondPlayerName?: string;
    }) => {
      onlineSocketRef.current?.leaveRoomAndDispose();
      onlineSocketRef.current = null;
      clearOnlineSession();
      clearRoomQueryParam();
      setOnlineSession(null);
      setOnlineBusy(false);
      setOnlineModalError(null);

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

  const handleCreateOnlineRoom = useCallback(
    async (hostName: string) => {
      setOnlineBusy(true);
      setOnlineModalError(null);
      const nextPrefs = { ...prefs, playerName: hostName };
      setPrefs(nextPrefs);
      savePreferences(nextPrefs);

      try {
        onlineSocketRef.current?.leaveRoomAndDispose();
        onlineSocketRef.current = null;

        const created = await createOnlineRoom(hostName);
        const lobbySeed: OnlineActiveState = {
          roomCode: created.roomCode,
          seatIndex: 0,
          playerId: created.playerId,
          playerToken: created.playerToken,
          playerName: created.hostName,
          hostName: created.hostName,
          guestName: null,
          roomPhase: 'waiting',
          connectionState: 'connecting',
          connectedSeats: [true, false],
          scopedState: null,
          rackOrderIds: [],
          rematchVotes: [false, false],
          actionPending: false,
          endgameDismissed: false,
        };
        persistOnlineSnapshot(lobbySeed);
        setOnlineBusy(false);

        connectOnlineSocket({
          roomCode: created.roomCode,
          playerName: created.hostName,
          playerToken: created.playerToken,
          initialSeedState: lobbySeed,
        });
      } catch (err) {
        setOnlineBusy(false);
        setOnlineModalError(
          err instanceof Error
            ? err.message
            : 'Otaq yaratmaq mümkün olmadı. Zəhmət olmasa yenidən cəhd edin.',
        );
      }
    },
    [prefs, persistOnlineSnapshot, connectOnlineSocket],
  );

  const handleJoinOnlineRoom = useCallback(
    (roomCode: string, guestName: string) => {
      const normalized = normalizeRoomCode(roomCode);
      if (!isValidRoomCode(normalized)) {
        setOnlineModalError('Otaq kodu 6 düzgün simvoldan ibarət olmalıdır.');
        return;
      }
      setOnlineBusy(true);
      setOnlineModalError(null);
      setInviteErrorAz(null);

      const nextPrefs = { ...prefs, playerName: guestName };
      setPrefs(nextPrefs);
      savePreferences(nextPrefs);

      connectOnlineSocket({
        roomCode: normalized,
        playerName: guestName,
        playerToken:
          onlineSession?.roomCode === normalized ? onlineSession.playerToken : undefined,
      });
    },
    [prefs, onlineSession, connectOnlineSocket],
  );

  const handleCancelWaitingLobby = useCallback(() => {
    onlineSocketRef.current?.leaveRoomAndDispose();
    onlineSocketRef.current = null;
    clearOnlineSession();
    setOnlineSession(null);
    setOnlineBusy(false);
    setOnlineModalError(null);
  }, []);

  const handleRevealPassCurtain = useCallback(() => {
    if (!gameState) return;
    const updated: GameState = { ...gameState, passCurtainOpen: false };
    setGameState(updated);
    saveActiveGame(updated);
    soundFX.playTileTap();
  }, [gameState]);

  const handleDismissEndgameModal = useCallback(() => {
    if (onlineScoped) {
      setOnlineSession((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, endgameDismissed: true };
        persistOnlineSnapshot(updated);
        return updated;
      });
      return;
    }
    if (!gameState) return;
    const updated: GameState = { ...gameState, endgameDismissed: true };
    setGameState(updated);
    saveActiveGame(updated);
  }, [onlineScoped, persistOnlineSnapshot, gameState]);

  const handleCopyActiveRoomCode = useCallback(async () => {
    if (!onlineScoped) return;
    try {
      await navigator.clipboard.writeText(onlineScoped.roomCode);
      showToast(`Otaq kodu kopyalandı: ${onlineScoped.roomCode}`);
    } catch {
      // Ignore
    }
  }, [onlineScoped, showToast]);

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

  if (!dict || !gameState || !activeBoard) {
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

  const p0 = onlineScoped ? onlineScoped.players[0] : gameState.players[0];
  const p1 = onlineScoped ? onlineScoped.players[1] : gameState.players[1];
  const currentTurnIdx = onlineScoped
    ? onlineScoped.currentPlayerIndex
    : gameState.currentPlayerIndex;

  const mySeatIdx = onlineScoped ? onlineScoped.myPlayerIndex : null;
  const oppSeatIdx: 0 | 1 = mySeatIdx === 0 ? 1 : 0;
  const opponentRackCount = onlineScoped
    ? onlineScoped.players[oppSeatIdx].rackCount
    : gameState.players[gameState.mode === 'pass_and_play' && gameState.currentPlayerIndex === 1 ? 0 : 1].rack.length;

  const opponentOfflineInOnline = Boolean(
    onlineScoped &&
      onlineSession &&
      !onlineSession.connectedSeats[oppSeatIdx],
  );

  let bannerClass = 'live-preview-banner live-preview-banner--idle';
  let bannerText = '';

  if (onlineScoped && onlineSession) {
    if (onlineSession.connectionState !== 'connected') {
      bannerClass = 'live-preview-banner live-preview-banner--warn';
      bannerText = 'Serverlə əlaqə bərpa edilir...';
    } else if (onlineSession.actionPending) {
      bannerText = 'Gediş serverdə yoxlanılır...';
    } else if (onlineScoped.status === 'finished') {
      bannerText = 'Oyun başa çatdı — sözlərin izahına baxmaq üçün taxtaya toxunun';
    } else if (!isMyOnlineTurn) {
      if (opponentOfflineInOnline) {
        bannerClass = 'live-preview-banner live-preview-banner--warn';
        bannerText = `${onlineScoped.players[oppSeatIdx].name} bağlantısı kəsilib — yenidən qoşulması gözlənilir...`;
      } else {
        bannerText = `Növbə: ${onlineScoped.players[oppSeatIdx].name} — gediş gözlənilir...`;
      }
    } else if (isBoardEmpty(activeBoard) && drafts.length === 0) {
      bannerText = 'Sizin növbənizdir — ilk sözü mərkəzi ★ (H8) xanasından keçirərək düzün';
    } else {
      bannerText = 'Sizin növbənizdir — rəfdən hərf seçib taxtaya toxunun';
    }
  } else {
    bannerText = aiThinking
      ? `${p1.name} düşünür...`
      : passCurtainOpen
        ? `Növbə: ${localActivePlayer?.name} — davam etmək üçün rəfi açın`
        : isBoardEmpty(activeBoard) && drafts.length === 0
          ? 'İlk sözü mərkəzi ★ (H8) xanasından keçirərək düzün'
          : 'Rəfdən hərf seçib taxtaya toxunun (və ya klaviatura ilə yazın)';
  }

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

  const canShuffleRack = onlineScoped
    ? onlineScoped.status === 'playing' && drafts.length === 0
    : canHumanInteract;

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
            onClick={() => {
              setOnlineModalError(null);
              setNewGameInitialTab(isOnlineMatch ? 'online' : 'vs_ai');
              setShowNewGameModal(true);
            }}
          >
            <PlusCircle size={16} />
            <span>Yeni Oyun</span>
          </button>
        </nav>
      </header>

      {/* Main Workspace */}
      <main className="game-workspace">
        {/* Scoreboard (+ Online Room Strip when in an online match) */}
        <section className="scoreboard-stack" aria-label="Xal cədvəli">
          {onlineScoped && onlineSession && (
            <div className="online-match-bar">
              <button
                type="button"
                id="active-room-pill"
                className="room-pill-btn"
                onClick={handleCopyActiveRoomCode}
                title="Otaq kodunu kopyala"
              >
                <Copy size={12} />
                <span>Otaq: {onlineScoped.roomCode}</span>
              </button>
              <span
                id="online-connection-pill"
                className={`conn-status-pill ${
                  onlineSession.connectionState === 'connected'
                    ? 'conn-status-pill--ok'
                    : 'conn-status-pill--warn'
                }`}
              >
                {onlineSession.connectionState === 'connected'
                  ? 'Onlayn · Vaxtsız'
                  : 'Yenidən qoşulur...'}
              </span>
            </div>
          )}

          <div className="scoreboard">
            <div
              className={`score-card ${currentTurnIdx === 0 && activeStatus === 'playing' ? 'score-card--active' : ''}`}
            >
              <div className="score-card__header">
                <span className="score-card__name">
                  {onlineScoped && onlineSession && (
                    <span
                      className={`presence-dot ${
                        onlineSession.connectedSeats[0]
                          ? 'presence-dot--online'
                          : 'presence-dot--offline'
                      }`}
                      title={onlineSession.connectedSeats[0] ? 'Bağlantıdadır' : 'Bağlantı kəsilib'}
                      aria-label={
                        onlineSession.connectedSeats[0] ? 'Bağlantıdadır' : 'Bağlantı kəsilib'
                      }
                    />
                  )}
                  {p0.name}
                  {mySeatIdx === 0 ? ' (Siz)' : ''}
                </span>
                {currentTurnIdx === 0 && activeStatus === 'playing' && (
                  <span className="turn-badge">
                    {onlineScoped
                      ? mySeatIdx === 0
                        ? 'Sizin növbə'
                        : 'Növbə'
                      : gameState.mode === 'vs_ai'
                        ? 'Sizin növbə'
                        : 'Növbə'}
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
              <span className="bag-pill__count">{activeBagCount}</span>
              <span className="bag-pill__label">Torba</span>
            </button>

            <div
              className={`score-card ${currentTurnIdx === 1 && activeStatus === 'playing' ? 'score-card--active' : ''}`}
            >
              <div className="score-card__header">
                <span className="score-card__name">
                  {onlineScoped && onlineSession && (
                    <span
                      className={`presence-dot ${
                        onlineSession.connectedSeats[1]
                          ? 'presence-dot--online'
                          : 'presence-dot--offline'
                      }`}
                      title={onlineSession.connectedSeats[1] ? 'Bağlantıdadır' : 'Bağlantı kəsilib'}
                      aria-label={
                        onlineSession.connectedSeats[1] ? 'Bağlantıdadır' : 'Bağlantı kəsilib'
                      }
                    />
                  )}
                  {p1.name}
                  {mySeatIdx === 1 ? ' (Siz)' : ''}
                </span>
                {currentTurnIdx === 1 && activeStatus === 'playing' && (
                  <span className={`turn-badge ${aiThinking ? 'turn-badge--thinking' : ''}`}>
                    {aiThinking
                      ? 'Düşünür...'
                      : onlineScoped && mySeatIdx === 1
                        ? 'Sizin növbə'
                        : 'Növbə'}
                  </span>
                )}
              </div>
              <div id="player-1-score" className="score-card__points">
                {p1.score}
              </div>
            </div>
          </div>
        </section>

        {/* Board + Player Tray */}
        <section className="board-column" aria-label="Oyun taxtası və hərf rəfi">
          <BoardGrid
            board={activeBoard}
            drafts={drafts}
            preview={preview}
            lastMoveCoords={activeLastMoveCoords}
            cursor={canHumanInteract ? cursor : null}
            zoomed={zoomed}
            canInteract={canHumanInteract}
            onCellClick={handleCellClick}
            onRecallDraftAt={handleRecallDraftAt}
            onDropRackTileOnCell={(tileId, r, c) => {
              const tile = viewerRack.find((t) => t.id === tileId);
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
                  Növbə: {localActivePlayer?.name} — Rəfi Göstər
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
                  disabled={!canShuffleRack}
                  title="Rəfdəki hərfləri qarışdır"
                >
                  <Shuffle size={15} />
                  <span>Qarışdır</span>
                </button>
              )}

              {isOnlineMatch ? (
                <button
                  id="resign-btn"
                  className="btn-secondary btn-resign-subtle"
                  onClick={() => setShowResignModal(true)}
                  disabled={
                    activeStatus !== 'playing' ||
                    onlineSession?.connectionState !== 'connected' ||
                    Boolean(onlineSession?.actionPending)
                  }
                  title="Oyunu təslim olaraq bitir"
                >
                  <Flag size={15} />
                  <span>Təslim ol</span>
                </button>
              ) : (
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
              )}

              <button
                id="exchange-btn"
                className="btn-secondary"
                onClick={handleOpenExchangeModal}
                disabled={!canHumanInteract || activeBagCount < RACK_SIZE}
                title={
                  activeBagCount < RACK_SIZE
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
                Gediş #{activeTurnNumber}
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

            {activeMoveHistory.length === 0 ? (
              <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--walnut-600)' }}>
                Hələ heç bir gediş edilməyib.
              </p>
            ) : (
              <div className="history-list">
                {[...activeMoveHistory].reverse().map((entry, idx) => (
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
                      {entry.type === 'resign' && (
                        <span style={{ color: 'var(--invalid-500)', fontWeight: 600 }}>
                          Təslim oldu
                        </span>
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

      {showExchangeModal && (
        <ExchangeModal
          rack={viewerRack}
          bagCount={activeBagCount}
          onConfirm={handleConfirmExchange}
          onCancel={handleCancelExchangeModal}
        />
      )}

      {showBagModal && (
        <TileBagModal
          board={activeBoard}
          viewerRack={viewerRack}
          bagCount={activeBagCount}
          opponentRackCount={opponentRackCount}
          onClose={() => setShowBagModal(false)}
        />
      )}

      {showNewGameModal && (
        <NewGameModal
          initialDifficulty={prefs.defaultDifficulty}
          initialPlayerName={prefs.playerName ?? ''}
          initialTab={newGameInitialTab}
          canCancel={true}
          onlineBusy={onlineBusy}
          onlineErrorAz={onlineModalError}
          waitingLobby={
            onlineSession && onlineSession.roomPhase === 'waiting'
              ? {
                  roomCode: onlineSession.roomCode,
                  hostName: onlineSession.hostName,
                  connectionState: onlineSession.connectionState,
                }
              : null
          }
          onClearOnlineError={() => setOnlineModalError(null)}
          onStartLocal={handleStartLocalGame}
          onCreateOnlineRoom={handleCreateOnlineRoom}
          onJoinOnlineRoom={handleJoinOnlineRoom}
          onCancelWaitingLobby={handleCancelWaitingLobby}
          onCancel={() => {
            setOnlineModalError(null);
            setShowNewGameModal(false);
          }}
        />
      )}

      {inviteRoomCode && (
        <JoinInviteModal
          roomCode={inviteRoomCode}
          initialPlayerName={prefs.playerName ?? ''}
          busy={onlineBusy}
          errorAz={inviteErrorAz}
          onJoin={(guestName) => handleJoinOnlineRoom(inviteRoomCode, guestName)}
          onCancel={() => {
            onlineSocketRef.current?.dispose();
            onlineSocketRef.current = null;
            setOnlineBusy(false);
            setInviteErrorAz(null);
            setInviteRoomCode(null);
            clearRoomQueryParam();
          }}
        />
      )}

      {showResignModal && (
        <ResignConfirmModal
          onConfirm={handleConfirmResign}
          onCancel={() => setShowResignModal(false)}
        />
      )}

      {showHintsModal && !isOnlineMatch && (
        <HintsModal
          hints={hints}
          loading={hintsLoading}
          onApplyHint={handleApplyHintToBoard}
          onClose={() => setShowHintsModal(false)}
        />
      )}

      {showStatsModal && (
        <StatsModal
          aiStats={stats}
          onlineStats={onlineStats}
          initialTab={isOnlineMatch ? 'online' : 'vs_ai'}
          onClose={() => setShowStatsModal(false)}
        />
      )}

      {showRulesModal && <RulesModal onClose={() => setShowRulesModal(false)} />}

      {showEndgameModal &&
        (onlineScoped && onlineScoped.endgame ? (
          <EndgameModal
            endgame={onlineScoped.endgame}
            players={onlineScoped.players}
            viewerPlayerId={onlineScoped.players[onlineScoped.myPlayerIndex].id}
            isOnline={true}
            mySeatIndex={onlineScoped.myPlayerIndex}
            rematchVotes={onlineSession?.rematchVotes}
            opponentConnected={onlineSession?.connectedSeats[oppSeatIdx] ?? false}
            onRequestRematch={() => onlineSocketRef.current?.requestRematch()}
            onNewGame={() => {
              setNewGameInitialTab('online');
              setShowNewGameModal(true);
            }}
            onClose={handleDismissEndgameModal}
          />
        ) : gameState.endgame ? (
          <EndgameModal
            endgame={gameState.endgame}
            players={gameState.players}
            viewerPlayerId={gameState.mode === 'vs_ai' ? gameState.players[0].id : null}
            onNewGame={() => {
              setNewGameInitialTab(gameState.mode);
              setShowNewGameModal(true);
            }}
            onClose={handleDismissEndgameModal}
          />
        ) : null)}
    </div>
  );
}

export default App;
