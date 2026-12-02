import React, { useState } from 'react';
import {
  BOARD_SIZE,
  BONUS_LAYOUT,
  type BoardGrid as BoardGridType,
  type DraftPlacement,
} from '../../core/board';
import type { DraftPreviewResult } from '../../core/engine';

export interface CursorState {
  row: number;
  col: number;
  direction: 'H' | 'V';
}

interface BoardGridProps {
  board: BoardGridType;
  drafts: readonly DraftPlacement[];
  preview: DraftPreviewResult;
  lastMoveCoords: readonly { row: number; col: number }[];
  cursor: CursorState | null;
  zoomed: boolean;
  canInteract: boolean;
  onCellClick: (row: number, col: number) => void;
  onRecallDraftAt: (row: number, col: number) => void;
  onDropRackTileOnCell: (tileId: string, row: number, col: number) => void;
  onMoveDraftToCell: (fromRow: number, fromCol: number, toRow: number, toCol: number) => void;
  onInspectCommittedCell: (row: number, col: number) => void;
}

const COL_LABELS = Array.from({ length: BOARD_SIZE }, (_, i) => String.fromCharCode(65 + i));
const ROW_LABELS = Array.from({ length: BOARD_SIZE }, (_, i) => String(i + 1));

export const BoardGrid: React.FC<BoardGridProps> = ({
  board,
  drafts,
  preview,
  lastMoveCoords,
  cursor,
  zoomed,
  canInteract,
  onCellClick,
  onRecallDraftAt,
  onDropRackTileOnCell,
  onMoveDraftToCell,
  onInspectCommittedCell,
}) => {
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const draftByCoord = new Map<string, DraftPlacement>();
  for (const d of drafts) {
    draftByCoord.set(`${d.row},${d.col}`, d);
  }

  const lastMoveSet = new Set(lastMoveCoords.map((c) => `${c.row},${c.col}`));

  // Map each cell in formed words to valid/invalid pre-submit highlight state
  const cellValidationState = new Map<string, 'valid' | 'invalid'>();
  if (preview.status === 'valid' || preview.status === 'invalid_words') {
    for (const wc of preview.wordChecks) {
      for (const cell of wc.cells) {
        const key = `${cell.row},${cell.col}`;
        if (!wc.isValid) {
          cellValidationState.set(key, 'invalid');
        } else if (!cellValidationState.has(key)) {
          cellValidationState.set(key, 'valid');
        }
      }
    }
  }

  const anchorKey = preview.anchorCell
    ? `${preview.anchorCell.row},${preview.anchorCell.col}`
    : null;

  return (
    <div
      id="scrabble-board-viewport"
      className={`board-viewport ${zoomed ? 'board-viewport--zoomed' : ''}`}
    >
      <div className="board-grid-wrapper">
        <div className="board-coords-top" aria-hidden="true">
          <div />
          {COL_LABELS.map((lbl) => (
            <div key={lbl}>{lbl}</div>
          ))}
        </div>

        <div className="board-body-row">
          <div className="board-coords-left" aria-hidden="true">
            {ROW_LABELS.map((lbl) => (
              <div key={lbl}>{lbl}</div>
            ))}
          </div>

          <div className="board-grid" role="grid" aria-label="SözTaxtası 15x15 oyun taxtası">
            {Array.from({ length: BOARD_SIZE }, (_, r) =>
              Array.from({ length: BOARD_SIZE }, (_, c) => {
                const key = `${r},${c}`;
                const committed = board[r][c];
                const draft = draftByCoord.get(key);
                const bonus = BONUS_LAYOUT[r][c];
                const valState = cellValidationState.get(key);
                const isLastMove = drafts.length === 0 && lastMoveSet.has(key);
                const isCursor =
                  cursor !== null && cursor.row === r && cursor.col === c && !committed && !draft;

                const classNames = ['board-cell'];
                if (!committed && !draft && bonus) {
                  classNames.push(`board-cell--bonus-${bonus}`);
                }
                if (isCursor) classNames.push('board-cell--cursor');
                if (dragOverKey === key) classNames.push('board-cell--drop-over');
                if (valState === 'valid') classNames.push('board-cell--preview-valid');
                else if (valState === 'invalid') classNames.push('board-cell--preview-invalid');
                else if (isLastMove) classNames.push('board-cell--last-move');

                return (
                  <div
                    key={key}
                    id={`cell-${r}-${c}`}
                    role="gridcell"
                    aria-label={`Xana ${COL_LABELS[c]}${r + 1}`}
                    className={classNames.join(' ')}
                    onClick={() => {
                      if (draft) {
                        if (canInteract) onRecallDraftAt(r, c);
                      } else if (committed) {
                        onInspectCommittedCell(r, c);
                      } else if (canInteract) {
                        onCellClick(r, c);
                      }
                    }}
                    onDragOver={(e) => {
                      if (!canInteract || committed || draft) return;
                      e.preventDefault();
                      if (dragOverKey !== key) setDragOverKey(key);
                    }}
                    onDragLeave={() => {
                      if (dragOverKey === key) setDragOverKey(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverKey(null);
                      if (!canInteract || committed || draft) return;
                      const rackTileId = e.dataTransfer.getData('text/rack-tile-id');
                      if (rackTileId) {
                        onDropRackTileOnCell(rackTileId, r, c);
                        return;
                      }
                      const draftFrom = e.dataTransfer.getData('text/draft-coord');
                      if (draftFrom) {
                        const [fr, fc] = draftFrom.split(',').map(Number);
                        if (!Number.isNaN(fr) && !Number.isNaN(fc)) {
                          onMoveDraftToCell(fr, fc, r, c);
                        }
                      }
                    }}
                  >
                    {committed && (
                      <div
                        className={`tile-chip ${committed.isBlank ? 'tile-chip--blank' : ''}`}
                        title={
                          committed.isBlank
                            ? `${committed.letter} (Joker — 0 xal)`
                            : `${committed.letter} (${committed.points} xal)`
                        }
                      >
                        <span className="tile-chip__letter">{committed.letter}</span>
                        <span className="tile-chip__pts">
                          {committed.isBlank ? '0' : committed.points}
                        </span>
                      </div>
                    )}

                    {draft && (
                      <div
                        className={`tile-chip tile-chip--draft ${draft.tile.isBlank ? 'tile-chip--blank' : ''}`}
                        draggable={canInteract}
                        onDragStart={(e) => {
                          e.dataTransfer.setData('text/draft-coord', `${r},${c}`);
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        title="Geri qaytarmaq üçün toxunun"
                      >
                        <span className="tile-chip__letter">{draft.assignedLetter}</span>
                        <span className="tile-chip__pts">
                          {draft.tile.isBlank ? '0' : draft.tile.points}
                        </span>
                      </div>
                    )}

                    {!committed && !draft && isCursor && (
                      <div className="cell-cursor-arrow">
                        {cursor.direction === 'H' ? '→' : '↓'}
                      </div>
                    )}

                    {!committed && !draft && !isCursor && bonus === 'STAR' && (
                      <span className="cell-star-icon" aria-hidden="true">
                        ★
                      </span>
                    )}

                    {!committed && !draft && !isCursor && bonus && bonus !== 'STAR' && (
                      <span className="cell-bonus-label" aria-hidden="true">
                        {bonus}
                      </span>
                    )}

                    {anchorKey === key && preview.status === 'valid' && (
                      <span className="cell-score-badge cell-score-badge--valid">
                        +{preview.totalScore}
                        {preview.bingoBonus > 0 ? ' ★' : ''}
                      </span>
                    )}

                    {anchorKey === key && preview.status === 'invalid_words' && (
                      <span className="cell-score-badge cell-score-badge--invalid">✕</span>
                    )}
                  </div>
                );
              }),
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
