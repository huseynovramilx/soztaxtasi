import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Share2, Users, Wifi, WifiOff, X } from 'lucide-react';
import {
  AZ_LETTERS,
  AZ_VOWELS,
  TILE_DISTRIBUTION,
  type AzLetter,
  type RackTile,
} from '../../core/alphabet';
import { formatCoord, type BoardGrid } from '../../core/board';
import type { AiDifficulty, EndgameSummary, GameMode } from '../../core/engine';
import {
  isValidRoomCode,
  normalizeRoomCode,
  sanitizePlayerNameAz,
} from '../../core/protocol';
import { computeUnseenTileCounts } from '../../core/redaction';
import type { GeneratedMove } from '../../ai/movegen';
import type { ConnectionState } from '../../online/onlineClient';
import type { OnlinePlayerStats, PlayerStats } from '../../session/gameStorage';

interface ModalShellProps {
  titleId: string;
  title: string;
  onClose?: () => void;
  canClose?: boolean;
  children: React.ReactNode;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const ModalShell: React.FC<ModalShellProps> = ({
  titleId,
  title,
  onClose,
  canClose = true,
  children,
}) => {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  const canCloseRef = useRef(canClose);

  useEffect(() => {
    onCloseRef.current = onClose;
    canCloseRef.current = canClose;
  }, [onClose, canClose]);

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const card = cardRef.current;
    if (card) {
      const focusables = card.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        card.focus();
      }
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (canCloseRef.current && onCloseRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onCloseRef.current();
        }
        return;
      }

      if (e.key === 'Tab' && cardRef.current) {
        const nodes = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (nodes.length === 0) {
          e.preventDefault();
          return;
        }
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const active = document.activeElement as HTMLElement | null;

        if (e.shiftKey) {
          if (!active || active === first || !cardRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !cardRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus();
      }
    };
  }, []);

  return (
    <div
      className="modal-backdrop"
      onClick={canClose && onClose ? onClose : undefined}
    >
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">
            {title}
          </h2>
          {canClose && onClose && (
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Bağla">
              <X size={16} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
};

function buildInviteUrl(roomCode: string): string {
  if (typeof window === 'undefined') return `?room=${roomCode}`;
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('room', roomCode);
  return url.toString();
}

/* 1. Blank (Joker ★) 32-Letter Picker Modal */
export const BlankPickerModal: React.FC<{
  onSelect: (letter: AzLetter) => void;
  onCancel: () => void;
}> = ({ onSelect, onCancel }) => {
  const vowels = AZ_LETTERS.filter((l) => AZ_VOWELS.has(l));
  const consonants = AZ_LETTERS.filter((l) => !AZ_VOWELS.has(l));

  return (
    <ModalShell
      titleId="blank-picker-title"
      title="Joker (★) üçün hərf seçin"
      onClose={onCancel}
    >
      <p style={{ margin: '0 0 8px', fontSize: '0.8rem', fontWeight: 700 }}>
        Saitlər ({vowels.length})
      </p>
      <div className="letter-picker-grid">
        {vowels.map((l) => (
          <button
            key={l}
            id={`blank-pick-${l}`}
            className="letter-pick-btn"
            onClick={() => onSelect(l)}
          >
            {l}
          </button>
        ))}
      </div>
      <p style={{ margin: '0 0 8px', fontSize: '0.8rem', fontWeight: 700 }}>
        Samitlər ({consonants.length})
      </p>
      <div className="letter-picker-grid">
        {consonants.map((l) => (
          <button
            key={l}
            id={`blank-pick-${l}`}
            className="letter-pick-btn"
            onClick={() => onSelect(l)}
          >
            {l}
          </button>
        ))}
      </div>
    </ModalShell>
  );
};

/* 2. Tile Exchange Modal */
export const ExchangeModal: React.FC<{
  rack: readonly RackTile[];
  bagCount: number;
  onConfirm: (tileIds: string[]) => void;
  onCancel: () => void;
}> = ({ rack, bagCount, onConfirm, onCancel }) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const toggle = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <ModalShell
      titleId="exchange-modal-title"
      title={`Hərf Dəyiş (${bagCount} torbada)`}
      onClose={onCancel}
    >
      <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: 'var(--walnut-600)' }}>
        Dəyişmək istədiyiniz daşlara toxunun. Bu gediş növbənizi ötürəcək.
      </p>
      <div className="rack-stand" style={{ marginBottom: 16 }}>
        {rack.map((tile) => {
          const picked = selectedIds.has(tile.id);
          return (
            <button
              key={tile.id}
              className={`rack-tile-btn ${picked ? 'rack-tile-btn--selected' : ''}`}
              onClick={() => toggle(tile.id)}
            >
              <span className="rack-tile-btn__letter">
                {tile.isBlank ? '★' : tile.letter}
              </span>
              <span className="rack-tile-btn__pts">{tile.points}</span>
            </button>
          );
        })}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn-secondary" onClick={onCancel}>
          Ləğv et
        </button>
        <button
          id="confirm-exchange-btn"
          className="btn-play"
          disabled={selectedIds.size === 0}
          onClick={() => onConfirm(Array.from(selectedIds))}
        >
          {selectedIds.size} hərfi dəyiş
        </button>
      </div>
    </ModalShell>
  );
};

/* 3. Tile Bag / Unseen Tiles Modal (Derived cleanly without needing state.bag or opponent.rack) */
export const TileBagModal: React.FC<{
  board: BoardGrid;
  viewerRack: readonly RackTile[];
  bagCount: number;
  opponentRackCount: number;
  onClose: () => void;
}> = ({ board, viewerRack, bagCount, opponentRackCount, onClose }) => {
  const { counts, totalUnseen } = computeUnseenTileCounts(board, viewerRack);

  return (
    <ModalShell
      titleId="bag-modal-title"
      title="Torba və Görünməyən Daşlar"
      onClose={onClose}
    >
      <p style={{ margin: '0 0 12px', fontSize: '0.82rem', color: 'var(--walnut-600)' }}>
        Torbada <strong>{bagCount}</strong> daş qalıb (rəqibin rəfindəki{' '}
        <strong>{opponentRackCount}</strong> daş daxil olmaqla cəmi{' '}
        <strong>{totalUnseen}</strong> görünməyən daş):
      </p>
      <div className="bag-grid">
        {TILE_DISTRIBUTION.map((spec) => {
          const rem = counts.get(spec.letter) ?? 0;
          return (
            <div
              key={spec.letter}
              className={`bag-item ${rem === 0 ? 'bag-item--depleted' : ''}`}
            >
              <span>
                {spec.letter === '*' ? '★' : spec.letter}
                <sub style={{ fontSize: '0.62rem', color: 'var(--walnut-600)', marginLeft: 1 }}>
                  {spec.points}
                </sub>
              </span>
              <span style={{ color: 'var(--accent-primary)' }}>×{rem}</span>
            </div>
          );
        })}
      </div>
    </ModalShell>
  );
};

/* 4. New Game & Online Lobby Modal */
export interface OnlineWaitingLobbyView {
  roomCode: string;
  hostName: string;
  connectionState: ConnectionState;
}

export const NewGameModal: React.FC<{
  initialDifficulty: AiDifficulty;
  initialPlayerName: string;
  initialTab?: GameMode;
  canCancel: boolean;
  onlineBusy: boolean;
  onlineErrorAz: string | null;
  waitingLobby: OnlineWaitingLobbyView | null;
  onClearOnlineError: () => void;
  onStartLocal: (opts: {
    mode: 'vs_ai' | 'pass_and_play';
    aiDifficulty: AiDifficulty;
    playerName?: string;
    secondPlayerName?: string;
  }) => void;
  onCreateOnlineRoom: (hostName: string) => void;
  onJoinOnlineRoom: (roomCode: string, guestName: string) => void;
  onCancelWaitingLobby: () => void;
  onCancel: () => void;
}> = ({
  initialDifficulty,
  initialPlayerName,
  initialTab = 'vs_ai',
  canCancel,
  onlineBusy,
  onlineErrorAz,
  waitingLobby,
  onClearOnlineError,
  onStartLocal,
  onCreateOnlineRoom,
  onJoinOnlineRoom,
  onCancelWaitingLobby,
  onCancel,
}) => {
  const [mode, setMode] = useState<GameMode>(initialTab);
  const [difficulty, setDifficulty] = useState<AiDifficulty>(initialDifficulty);
  const [p1Name, setP1Name] = useState('Oyunçu 1');
  const [p2Name, setP2Name] = useState('Oyunçu 2');
  const [onlineName, setOnlineName] = useState(initialPlayerName || 'Oyunçu');
  const [joinCode, setJoinCode] = useState('');
  const [copiedKind, setCopiedKind] = useState<'code' | 'link' | null>(null);

  const handleLocalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === 'online') return;
    onStartLocal({
      mode,
      aiDifficulty: difficulty,
      playerName: mode === 'pass_and_play' ? p1Name.trim() || 'Oyunçu 1' : undefined,
      secondPlayerName: mode === 'pass_and_play' ? p2Name.trim() || 'Oyunçu 2' : undefined,
    });
  };

  const handleCopyCode = async () => {
    if (!waitingLobby) return;
    try {
      await navigator.clipboard.writeText(waitingLobby.roomCode);
      setCopiedKind('code');
      window.setTimeout(() => setCopiedKind((c) => (c === 'code' ? null : c)), 2200);
    } catch {
      // Ignore clipboard permission refusal
    }
  };

  const handleShareLink = async () => {
    if (!waitingLobby) return;
    const inviteUrl = buildInviteUrl(waitingLobby.roomCode);
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'SözTaxtası — Dostla Oyna',
          text: `SözTaxtası otağıma qoşul! Otaq kodu: ${waitingLobby.roomCode}`,
          url: inviteUrl,
        });
        return;
      } catch {
        // Fall through to clipboard copy if user dismissed native share sheet
      }
    }
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopiedKind('link');
      window.setTimeout(() => setCopiedKind((c) => (c === 'link' ? null : c)), 2200);
    } catch {
      // Ignore
    }
  };

  const normalizedJoin = normalizeRoomCode(joinCode);
  const joinCodeReady = isValidRoomCode(normalizedJoin);
  const hasInvalidJoinChars = normalizedJoin.length > 0 && !/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]+$/.test(normalizedJoin);

  return (
    <ModalShell
      titleId="new-game-modal-title"
      title={waitingLobby ? 'Gözləmə Otağı' : 'Yeni Oyun Başlat'}
      onClose={waitingLobby ? undefined : onCancel}
      canClose={!waitingLobby && canCancel}
    >
      {waitingLobby ? (
        <div className="online-lobby-box">
          <p style={{ margin: '0 0 10px', fontSize: '0.84rem', color: 'var(--walnut-700)' }}>
            Bu 6 simvollu kodu və ya dəvət linkini dostunuza göndərin. Dostunuz qoşulan kimi oyun
            avtomatik başlayacaq:
          </p>

          <div id="lobby-room-code-display" className="room-code-banner" aria-label={`Otaq kodu ${waitingLobby.roomCode}`}>
            {waitingLobby.roomCode}
          </div>

          <div className="lobby-share-row">
            <button
              type="button"
              id="copy-room-code-btn"
              className="btn-secondary"
              onClick={handleCopyCode}
            >
              {copiedKind === 'code' ? <Check size={15} /> : <Copy size={15} />}
              <span>{copiedKind === 'code' ? 'Kod kopyalandı' : 'Kodu kopyala'}</span>
            </button>

            <button
              type="button"
              id="share-invite-link-btn"
              className="btn-play"
              style={{ padding: '9px 12px', fontSize: '0.83rem' }}
              onClick={handleShareLink}
            >
              {copiedKind === 'link' ? <Check size={15} /> : <Share2 size={15} />}
              <span style={{ marginLeft: 6 }}>
                {copiedKind === 'link' ? 'Link kopyalandı' : 'Dəvət linkini paylaş'}
              </span>
            </button>
          </div>

          <div className="lobby-waiting-status" role="status" aria-live="polite">
            {waitingLobby.connectionState === 'connected' ? (
              <>
                <Wifi size={15} />
                <span>Dostunuzun qoşulması gözlənilir... · Vaxtsız oyun</span>
              </>
            ) : (
              <>
                <WifiOff size={15} />
                <span>Serverlə əlaqə qurulur...</span>
              </>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
            <button
              type="button"
              id="cancel-lobby-btn"
              className="btn-secondary"
              onClick={onCancelWaitingLobby}
            >
              Otağı ləğv et
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="mode-switcher" role="tablist" aria-label="Oyun rejimi seçimi">
            <button
              type="button"
              id="mode-vs-ai-btn"
              role="tab"
              aria-selected={mode === 'vs_ai'}
              className={`btn-secondary ${mode === 'vs_ai' ? 'icon-btn--primary' : ''}`}
              onClick={() => {
                onClearOnlineError();
                setMode('vs_ai');
              }}
            >
              Süni İntellekt
            </button>
            <button
              type="button"
              id="mode-pass-play-btn"
              role="tab"
              aria-selected={mode === 'pass_and_play'}
              className={`btn-secondary ${mode === 'pass_and_play' ? 'icon-btn--primary' : ''}`}
              onClick={() => {
                onClearOnlineError();
                setMode('pass_and_play');
              }}
            >
              2 Nəfər (Cihaz)
            </button>
            <button
              type="button"
              id="mode-online-btn"
              role="tab"
              aria-selected={mode === 'online'}
              className={`btn-secondary ${mode === 'online' ? 'icon-btn--primary' : ''}`}
              onClick={() => {
                onClearOnlineError();
                setMode('online');
              }}
            >
              Onlayn (Dostla)
            </button>
          </div>

          {mode === 'online' ? (
            <div className="online-setup-stack">
              <label className="input-field-label">
                <span>Adınız</span>
                <input
                  id="online-player-name-input"
                  className="text-input"
                  type="text"
                  maxLength={20}
                  placeholder="Məsələn: Ramil"
                  value={onlineName}
                  onChange={(e) => setOnlineName(e.target.value)}
                />
              </label>

              {onlineErrorAz && (
                <div id="online-modal-error" className="online-error-box" role="alert">
                  {onlineErrorAz}
                </div>
              )}

              <div className="online-card">
                <div className="online-card__title">
                  <Users size={15} />
                  <span>Yeni Otaq Yarat (Dostla Oyna)</span>
                </div>
                <p className="online-card__desc">
                  Şəxsi otaq yaradın və linki dostunuza göndərin. Vaxtsız növbələr, ipucusuz
                  ədalətli yarış.
                </p>
                <button
                  type="button"
                  id="create-online-room-btn"
                  className="btn-play"
                  style={{ width: '100%' }}
                  disabled={onlineBusy}
                  onClick={() =>
                    onCreateOnlineRoom(sanitizePlayerNameAz(onlineName, 'Ev sahibi'))
                  }
                >
                  {onlineBusy ? 'Qoşulur...' : 'Yeni Otaq Yarat'}
                </button>
              </div>

              <form
                className="online-card"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!joinCodeReady || onlineBusy) return;
                  onJoinOnlineRoom(normalizedJoin, sanitizePlayerNameAz(onlineName, 'Qonaq'));
                }}
              >
                <div className="online-card__title">Otaq Kodu ilə Qoşul</div>
                <div className="join-code-row">
                  <input
                    id="join-room-code-input"
                    className="text-input join-code-input"
                    type="text"
                    maxLength={8}
                    placeholder="K7M4P9"
                    aria-label="6 simvollu otaq kodu"
                    value={joinCode}
                    onChange={(e) => {
                      onClearOnlineError();
                      setJoinCode(normalizeRoomCode(e.target.value).slice(0, 6));
                    }}
                  />
                  <button
                    type="submit"
                    id="join-online-room-btn"
                    className="btn-secondary icon-btn--primary"
                    disabled={!joinCodeReady || onlineBusy}
                  >
                    Qoşul
                  </button>
                </div>
                {hasInvalidJoinChars && (
                  <p className="online-hint-warn">
                    Qeyd: Otaq kodunda 0, O, 1, I, İ və L simvolları istifadə edilmir.
                  </p>
                )}
              </form>

              {canCancel && (
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                  <button type="button" className="btn-secondary" onClick={onCancel}>
                    Geri
                  </button>
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleLocalSubmit}>
              {mode === 'vs_ai' ? (
                <>
                  <p style={{ margin: '0 0 6px', fontSize: '0.82rem', fontWeight: 700 }}>
                    Çətinlik səviyyəsi
                  </p>
                  <div className="difficulty-grid">
                    <button
                      type="button"
                      id="diff-asan-btn"
                      className={`diff-option ${difficulty === 'asan' ? 'diff-option--active' : ''}`}
                      onClick={() => setDifficulty('asan')}
                    >
                      <span className="diff-option__title">Asan</span>
                      <span className="diff-option__desc">Gündəlik sözlər, rahat temp</span>
                    </button>
                    <button
                      type="button"
                      id="diff-orta-btn"
                      className={`diff-option ${difficulty === 'orta' ? 'diff-option--active' : ''}`}
                      onClick={() => setDifficulty('orta')}
                    >
                      <span className="diff-option__title">Orta</span>
                      <span className="diff-option__desc">Tarazlı rəqabət və rəf strategiyası</span>
                    </button>
                    <button
                      type="button"
                      id="diff-cetin-btn"
                      className={`diff-option ${difficulty === 'cetin' ? 'diff-option--active' : ''}`}
                      onClick={() => setDifficulty('cetin')}
                    >
                      <span className="diff-option__title">Çətin</span>
                      <span className="diff-option__desc">Tam lüğət, müdafiə və maksimum xal</span>
                    </button>
                  </div>
                </>
              ) : (
                <div className="player-inputs-grid">
                  <label className="input-field-label">
                    <span>1-ci oyunçunun adı</span>
                    <input
                      id="p1-name-input"
                      className="text-input"
                      type="text"
                      maxLength={20}
                      value={p1Name}
                      onChange={(e) => setP1Name(e.target.value)}
                    />
                  </label>
                  <label className="input-field-label">
                    <span>2-ci oyunçunun adı</span>
                    <input
                      id="p2-name-input"
                      className="text-input"
                      type="text"
                      maxLength={20}
                      value={p2Name}
                      onChange={(e) => setP2Name(e.target.value)}
                    />
                  </label>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                {canCancel && (
                  <button type="button" className="btn-secondary" onClick={onCancel}>
                    Geri
                  </button>
                )}
                <button type="submit" id="start-new-game-confirm-btn" className="btn-play">
                  Oyuna Başla
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </ModalShell>
  );
};

/* 4b. Direct URL Invite Modal (`?room=XXXXXX`) */
export const JoinInviteModal: React.FC<{
  roomCode: string;
  initialPlayerName: string;
  busy: boolean;
  errorAz: string | null;
  onJoin: (playerName: string) => void;
  onCancel: () => void;
}> = ({ roomCode, initialPlayerName, busy, errorAz, onJoin, onCancel }) => {
  const [name, setName] = useState(initialPlayerName || 'Qonaq');

  return (
    <ModalShell
      titleId="join-invite-modal-title"
      title={`Otağa Dəvət — ${roomCode}`}
      onClose={busy ? undefined : onCancel}
      canClose={!busy}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy) return;
          onJoin(sanitizePlayerNameAz(name, 'Qonaq'));
        }}
      >
        <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: 'var(--walnut-700)' }}>
          Dostunuz sizi <strong>{roomCode}</strong> kodlu onlayn SözTaxtası oyununa dəvət edib.
          Adınızı daxil edib oyuna qoşulun:
        </p>

        <label className="input-field-label" style={{ marginBottom: 12 }}>
          <span>Adınız</span>
          <input
            id="invite-player-name-input"
            className="text-input"
            type="text"
            maxLength={20}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        {errorAz && (
          <div id="invite-modal-error" className="online-error-box" role="alert" style={{ marginBottom: 12 }}>
            {errorAz}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onCancel}>
            Ləğv et
          </button>
          <button
            type="submit"
            id="confirm-join-invite-btn"
            className="btn-play"
            disabled={busy}
          >
            {busy ? 'Qoşulur...' : 'Oyuna Qoşul'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

/* 4c. Resign Confirmation Modal ("Təslim ol") */
export const ResignConfirmModal: React.FC<{
  onConfirm: () => void;
  onCancel: () => void;
}> = ({ onConfirm, onCancel }) => (
  <ModalShell
    titleId="resign-confirm-title"
    title="Təslim olmaq istəyirsiniz?"
    onClose={onCancel}
  >
    <p style={{ margin: '0 0 16px', fontSize: '0.86rem', color: 'var(--walnut-700)' }}>
      Təslim olsanız, hazırkı oyun dərhal başa çatacaq və rəqibiniz qalib elan olunacaq.
    </p>
    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
      <button type="button" className="btn-secondary" onClick={onCancel}>
        Xeyr, davam et
      </button>
      <button
        type="button"
        id="confirm-resign-btn"
        className="btn-danger"
        onClick={onConfirm}
      >
        Bəli, təslim ol
      </button>
    </div>
  </ModalShell>
);

/* 5. Hints Modal (Local Modes Only) */
export const HintsModal: React.FC<{
  hints: readonly GeneratedMove[];
  loading: boolean;
  onApplyHint: (move: GeneratedMove) => void;
  onClose: () => void;
}> = ({ hints, loading, onApplyHint, onClose }) => {
  return (
    <ModalShell
      titleId="hints-modal-title"
      title="İpucu — Mümkün Gedişlər"
      onClose={onClose}
    >
      {loading ? (
        <p style={{ fontSize: '0.88rem', color: 'var(--walnut-600)' }}>
          Ən yaxşı sözlər axtarılır...
        </p>
      ) : hints.length === 0 ? (
        <p style={{ fontSize: '0.88rem', color: 'var(--walnut-600)' }}>
          Hazırkı hərflərlə uyğun söz tapılmadı. Hərfləri dəyişməyi və ya növbəni keçməyi sınayın.
        </p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {hints.map((h, i) => (
            <div key={`${h.word}-${i}`} className="history-item" style={{ padding: '10px 12px' }}>
              <div>
                <strong style={{ fontSize: '0.96rem' }}>{h.word}</strong>
                <span style={{ fontSize: '0.76rem', color: 'var(--walnut-600)', marginLeft: 8 }}>
                  {formatCoord(h.startRow, h.startCol)} ({h.direction === 'H' ? 'Üfüqi →' : 'Şaquli ↓'})
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="history-pts">+{h.score} xal</span>
                <button
                  className="icon-btn icon-btn--primary"
                  onClick={() => onApplyHint(h)}
                >
                  Taxtaya düz
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </ModalShell>
  );
};

/* 6. Stats & Rules Modals (Isolated AI vs Online Tabs) */
export const StatsModal: React.FC<{
  aiStats: PlayerStats;
  onlineStats: OnlinePlayerStats;
  initialTab?: 'vs_ai' | 'online';
  onClose: () => void;
}> = ({ aiStats, onlineStats, initialTab = 'vs_ai', onClose }) => {
  const [tab, setTab] = useState<'vs_ai' | 'online'>(initialTab);
  const active = tab === 'vs_ai' ? aiStats : onlineStats;
  const winRate =
    active.gamesPlayed > 0 ? Math.round((active.wins / active.gamesPlayed) * 100) : 0;

  return (
    <ModalShell
      titleId="stats-modal-title"
      title="Oyun Statistikası"
      onClose={onClose}
    >
      <div className="mode-switcher" style={{ marginBottom: 12 }}>
        <button
          type="button"
          id="stats-tab-ai"
          className={`btn-secondary ${tab === 'vs_ai' ? 'icon-btn--primary' : ''}`}
          onClick={() => setTab('vs_ai')}
        >
          Süni İntellekt
        </button>
        <button
          type="button"
          id="stats-tab-online"
          className={`btn-secondary ${tab === 'online' ? 'icon-btn--primary' : ''}`}
          onClick={() => setTab('online')}
        >
          Onlayn Oyunlar
        </button>
      </div>

      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-box__val">{active.gamesPlayed}</div>
          <div className="stat-box__lbl">Oyun sayı</div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{winRate}%</div>
          <div className="stat-box__lbl">
            Qələbə faizi ({active.wins} Q / {active.losses} M)
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{active.bestGameScore}</div>
          <div className="stat-box__lbl">Ən yüksək oyun xalı</div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{active.highestTurnScore}</div>
          <div className="stat-box__lbl">Ən güclü tək gediş</div>
        </div>
      </div>

      {active.bestWord && (
        <div className="inspector-box" style={{ marginTop: 12, marginBottom: 0 }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--walnut-600)', fontWeight: 700 }}>
            Ən dəyərli sözünüz
          </div>
          <div className="inspector-surface">
            {active.bestWord.word} (+{active.bestWord.score} xal)
          </div>
        </div>
      )}
    </ModalShell>
  );
};

export const RulesModal: React.FC<{ onClose: () => void }> = ({ onClose }) => (
  <ModalShell
    titleId="rules-modal-title"
    title="SözTaxtası — Qaydalar"
    onClose={onClose}
  >
    <div style={{ fontSize: '0.84rem', lineHeight: 1.55, color: 'var(--walnut-800)' }}>
      <p style={{ marginTop: 0 }}>
        <strong>1. Azərbaycan Əlifbası (104 daş):</strong> Oyunda 32 Azərbaycan hərfi və 2 ədəd{' '}
        <strong>★ Joker</strong> (0 xal, istənilən hərfi əvəz edir) daşı var.
      </p>
      <p>
        <strong>2. İlk Gediş və Bitişiklik:</strong> İlk söz mərkəzi ulduz (<strong>H8</strong>,
        2x Söz bonusu verir) xanasından keçməlidir. Növbəti bütün sözlər mövcud hərflərə üfüqi və
        ya şaquli bitişməlidir.
      </p>
      <p>
        <strong>3. Şəkilçilər və Söz Formaları:</strong> Kök sözlərlə yanaşı standart qrammatik
        şəkilçili formalar (cəm <em>-lar/-lər</em>, hal, mənsubiyyət və feil zamanları:{' '}
        <em>su → suyu, kitab → kitablar, çörək → çörəyim</em>) qəbul edilir. Xüsusi isimlər və
        qısaltmalar qəbul edilmir.
      </p>
      <p>
        <strong>4. Canlı Yoxlama:</strong> Daşları taxtaya düzdükdə <em>Oyna</em> düyməsini
        basmazdan əvvəl sözün lüğətdə olub-olmadığı (yaşıl/qırmızı çərçivə) və qazanacağınız xal
        dərhal göstərilir.
      </p>
      <p>
        <strong>5. Bonus Xanalar və Bütöv Əl (+50):</strong> <strong>2H / 3H</strong> hərfin
        xalını, <strong>2S / 3S</strong> isə bütün sözün xalını artırır. Bir gedişdə rəfdəki
        bütün <strong>7 daşı</strong> oynasanız əlavə <strong>+50 xal</strong> qazanırsınız!
      </p>
      <p style={{ marginBottom: 0 }}>
        <strong>6. Onlayn Rejim (Dostla Oyna):</strong> 6 simvollu otaq kodu və ya dəvət linki ilə
        dostunuzla fərqli cihazlardan vaxtsız oynaya bilərsiniz. Ədalətli rəqabət üçün onlayn
        oyunda <em>İpucu</em> deaktivdir və hər iki tərəfin rəfi serverdə gizli saxlanılır.
      </p>
    </div>
  </ModalShell>
);

/* 7. Endgame Summary Modal (Supports Local & Online + Rematch + Remaining Rack Reveal) */
export const EndgameModal: React.FC<{
  endgame: EndgameSummary;
  players: readonly { id: string; name: string }[];
  viewerPlayerId: string | null;
  isOnline?: boolean;
  mySeatIndex?: 0 | 1;
  rematchVotes?: [boolean, boolean];
  opponentConnected?: boolean;
  onRequestRematch?: () => void;
  onNewGame: () => void;
  onClose: () => void;
}> = ({
  endgame,
  players,
  viewerPlayerId,
  isOnline = false,
  mySeatIndex,
  rematchVotes,
  opponentConnected = true,
  onRequestRematch,
  onNewGame,
  onClose,
}) => {
  const winner = players.find((p) => p.id === endgame.winnerId);
  const headline = !winner
    ? 'Oyun heç-heçə bitdi!'
    : (viewerPlayerId && winner.id === viewerPlayerId) || winner.name === 'Siz'
      ? 'Siz qalib gəldiniz!'
      : `${winner.name} qalib gəldi!`;

  const reasonLabel =
    endgame.reason === 'rack_out'
      ? 'Torba bitdi və rəfdəki bütün daşlar oynanıldı.'
      : endgame.reason === 'scoreless_limit'
        ? 'Ardıcıl 6 xalsız gediş (ötürmə/dəyişmə) baş verdi.'
        : 'Təslim olma ilə başa çatdı.';

  const iVoted = Boolean(isOnline && mySeatIndex !== undefined && rematchVotes?.[mySeatIndex]);
  const oppSeat: 0 | 1 | undefined =
    mySeatIndex === undefined ? undefined : mySeatIndex === 0 ? 1 : 0;
  const oppVoted = Boolean(isOnline && oppSeat !== undefined && rematchVotes?.[oppSeat]);

  return (
    <ModalShell titleId="endgame-modal-title" title={headline} onClose={onClose}>
      <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: 'var(--walnut-600)' }}>
        {reasonLabel}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
        {endgame.adjustments.map((adj) => {
          const remainingText =
            adj.remainingLetters.length > 0
              ? `Qalıq daşlar: ${adj.remainingLetters.map((l) => (l === '*' ? '★' : l)).join(', ')}`
              : 'Rəf tam boşaldıldı';

          return (
            <div
              key={adj.playerId}
              className="stat-box"
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}
            >
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.92rem' }}>{adj.playerName}</div>
                <div style={{ fontSize: '0.75rem', color: 'var(--walnut-600)' }}>
                  Oyun xalı: {adj.scoreBeforeAdjustment}{' '}
                  {adj.adjustment !== 0 && (
                    <span>
                      ({adj.adjustment > 0 ? `+${adj.adjustment}` : adj.adjustment} qalıq daş hesabı)
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--walnut-600)', marginTop: 2 }}>
                  {remainingText}
                </div>
              </div>
              <div className="stat-box__val">{adj.finalScore}</div>
            </div>
          );
        })}
      </div>

      {isOnline && !opponentConnected && (
        <p style={{ margin: '0 0 12px', fontSize: '0.78rem', color: 'var(--warn-500)', fontWeight: 600 }}>
          Rəqib hazırda bağlantıda deyil.
        </p>
      )}

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
        <button className="btn-secondary" onClick={onClose}>
          Taxtaya bax
        </button>
        {isOnline && onRequestRematch && (
          <button
            id="online-rematch-btn"
            className="btn-play"
            disabled={iVoted || !opponentConnected}
            onClick={onRequestRematch}
          >
            {iVoted
              ? 'Təklif göndərildi...'
              : oppVoted
                ? 'Rəqib təklif edir — Qəbul et!'
                : 'Yenidən Oyna'}
          </button>
        )}
        <button
          id="endgame-new-game-btn"
          className={isOnline ? 'btn-secondary' : 'btn-play'}
          onClick={onNewGame}
        >
          Yeni Oyun
        </button>
      </div>
    </ModalShell>
  );
};
