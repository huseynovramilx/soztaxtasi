import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  AZ_LETTERS,
  AZ_VOWELS,
  TILE_DISTRIBUTION,
  type AzLetter,
  type RackTile,
} from '../../core/alphabet';
import { formatCoord } from '../../core/board';
import type { AiDifficulty, GameMode, GameState } from '../../core/engine';
import type { GeneratedMove } from '../../ai/movegen';
import type { PlayerStats } from '../../session/gameStorage';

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

/* 3. Tile Bag / Unseen Tiles Modal */
export const TileBagModal: React.FC<{
  state: GameState;
  viewerPlayerIndex: 0 | 1;
  onClose: () => void;
}> = ({ state, viewerPlayerIndex, onClose }) => {
  const opponentIdx: 0 | 1 = viewerPlayerIndex === 0 ? 1 : 0;
  const unseenPool = [...state.bag, ...state.players[opponentIdx].rack];
  const counts = new Map<string, number>();
  for (const t of unseenPool) {
    counts.set(t.letter, (counts.get(t.letter) ?? 0) + 1);
  }

  return (
    <ModalShell
      titleId="bag-modal-title"
      title="Torba və Görünməyən Daşlar"
      onClose={onClose}
    >
      <p style={{ margin: '0 0 12px', fontSize: '0.82rem', color: 'var(--walnut-600)' }}>
        Torbada <strong>{state.bag.length}</strong> daş qalıb (rəqibin rəfindəki{' '}
        <strong>{state.players[opponentIdx].rack.length}</strong> daş daxil olmaqla cəmi{' '}
        <strong>{unseenPool.length}</strong> görünməyən daş):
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

/* 4. New Game Modal */
export const NewGameModal: React.FC<{
  initialDifficulty: AiDifficulty;
  canCancel: boolean;
  onStart: (opts: {
    mode: GameMode;
    aiDifficulty: AiDifficulty;
    playerName?: string;
    secondPlayerName?: string;
  }) => void;
  onCancel: () => void;
}> = ({ initialDifficulty, canCancel, onStart, onCancel }) => {
  const [mode, setMode] = useState<GameMode>('vs_ai');
  const [difficulty, setDifficulty] = useState<AiDifficulty>(initialDifficulty);
  const [p1Name, setP1Name] = useState('Oyunçu 1');
  const [p2Name, setP2Name] = useState('Oyunçu 2');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onStart({
      mode,
      aiDifficulty: difficulty,
      playerName: mode === 'pass_and_play' ? p1Name.trim() || 'Oyunçu 1' : undefined,
      secondPlayerName: mode === 'pass_and_play' ? p2Name.trim() || 'Oyunçu 2' : undefined,
    });
  };

  return (
    <ModalShell
      titleId="new-game-modal-title"
      title="Yeni Oyun Başlat"
      onClose={onCancel}
      canClose={canCancel}
    >
      <form onSubmit={handleSubmit}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button
            type="button"
            id="mode-vs-ai-btn"
            className={`btn-secondary ${mode === 'vs_ai' ? 'icon-btn--primary' : ''}`}
            style={{ flex: 1, padding: '10px' }}
            onClick={() => setMode('vs_ai')}
          >
            Süni İntellektə Qarşı
          </button>
          <button
            type="button"
            id="mode-pass-play-btn"
            className={`btn-secondary ${mode === 'pass_and_play' ? 'icon-btn--primary' : ''}`}
            style={{ flex: 1, padding: '10px' }}
            onClick={() => setMode('pass_and_play')}
          >
            2 Oyunçu (Eyni cihaz)
          </button>
        </div>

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
    </ModalShell>
  );
};

/* 5. Hints Modal */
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

/* 6. Stats & Rules Modals */
export const StatsModal: React.FC<{ stats: PlayerStats; onClose: () => void }> = ({
  stats,
  onClose,
}) => {
  const winRate =
    stats.gamesPlayed > 0 ? Math.round((stats.wins / stats.gamesPlayed) * 100) : 0;

  return (
    <ModalShell
      titleId="stats-modal-title"
      title="Oyun Statistikası (Süni İntellektə Qarşı)"
      onClose={onClose}
    >
      <div className="stats-grid">
        <div className="stat-box">
          <div className="stat-box__val">{stats.gamesPlayed}</div>
          <div className="stat-box__lbl">Oyun sayı</div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{winRate}%</div>
          <div className="stat-box__lbl">Qələbə faizi ({stats.wins} Q)</div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{stats.bestGameScore}</div>
          <div className="stat-box__lbl">Ən yüksək oyun xalı</div>
        </div>
        <div className="stat-box">
          <div className="stat-box__val">{stats.highestTurnScore}</div>
          <div className="stat-box__lbl">Ən güclü tək gediş</div>
        </div>
      </div>
      {stats.bestWord && (
        <div className="inspector-box" style={{ marginTop: 12, marginBottom: 0 }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--walnut-600)', fontWeight: 700 }}>
            Ən dəyərli sözünüz
          </div>
          <div className="inspector-surface">
            {stats.bestWord.word} (+{stats.bestWord.score} xal)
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
      <p style={{ marginBottom: 0 }}>
        <strong>5. Bonus Xanalar və Bütöv Əl (+50):</strong> <strong>2H / 3H</strong> hərfin
        xalını, <strong>2S / 3S</strong> isə bütün sözün xalını artırır. Bir gedişdə rəfdəki
        bütün <strong>7 daşı</strong> oynasanız əlavə <strong>+50 xal</strong> qazanırsınız!
      </p>
    </div>
  </ModalShell>
);

/* 7. Endgame Summary Modal */
export const EndgameModal: React.FC<{
  state: GameState;
  onNewGame: () => void;
  onClose: () => void;
}> = ({ state, onNewGame, onClose }) => {
  const end = state.endgame;
  if (!end) return null;

  const winner = state.players.find((p) => p.id === end.winnerId);
  const headline = !winner
    ? 'Oyun heç-heçə bitdi!'
    : winner.name === 'Siz'
      ? 'Siz qalib gəldiniz!'
      : `${winner.name} qalib gəldi!`;

  const reasonLabel =
    end.reason === 'rack_out'
      ? 'Torba bitdi və rəfdəki bütün daşlar oynanıldı.'
      : end.reason === 'scoreless_limit'
        ? 'Ardıcıl 6 xalsız gediş (ötürmə/dəyişmə) baş verdi.'
        : 'Təslim olma ilə başa çatdı.';

  return (
    <ModalShell titleId="endgame-modal-title" title={headline} onClose={onClose}>
      <p style={{ margin: '0 0 14px', fontSize: '0.84rem', color: 'var(--walnut-600)' }}>
        {reasonLabel}
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
        {end.adjustments.map((adj) => (
          <div
            key={adj.playerId}
            className="stat-box"
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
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
            </div>
            <div className="stat-box__val">{adj.finalScore}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
        <button className="btn-secondary" onClick={onClose}>
          Taxtaya bax
        </button>
        <button id="endgame-new-game-btn" className="btn-play" onClick={onNewGame}>
          Yeni Oyun
        </button>
      </div>
    </ModalShell>
  );
};
