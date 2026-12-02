/**
 * High-speed Appel-Jacobson Anchor + 32-bit Cross-Check Move Generator for SözTaxtası.
 */

import { type AzLetter, type RackTile } from '../core/alphabet';
import {
  BOARD_SIZE,
  BONUS_LAYOUT,
  CENTER_COORD,
  RACK_SIZE,
  BINGO_BONUS,
  isBoardEmpty,
  type BoardGrid,
} from '../core/board';
import {
  AzDictionary,
  indexToLetter,
  letterToIndex,
  type DifficultyTier,
} from '../core/dictionary';

export interface CandidatePlacement {
  tileId: string;
  row: number;
  col: number;
  assignedLetter: AzLetter;
  isBlank: boolean;
}

export interface GeneratedMove {
  word: string;
  direction: 'H' | 'V';
  startRow: number;
  startCol: number;
  placements: CandidatePlacement[];
  score: number;
  remainingRack: RackTile[];
}

function transposeBoard(board: BoardGrid): BoardGrid {
  const t: BoardGrid = Array.from({ length: BOARD_SIZE }, () =>
    Array(BOARD_SIZE).fill(null),
  );
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      t[c][r] = board[r][c];
    }
  }
  return t;
}

/**
 * Generate all legal Scrabble moves on `board` for `rack` within `maxTier`.
 * Note: Perpendicular cross-words are validated against `maxTier` when `strictCrossTier`
 * is true, or full dictionary (tier 3) so AI never plays an illegal cross-word.
 */
export function generateAllMoves(
  board: BoardGrid,
  rack: readonly RackTile[],
  dict: AzDictionary,
  maxTier: DifficultyTier = 3,
): GeneratedMove[] {
  if (rack.length === 0) return [];

  const boardEmpty = isBoardEmpty(board);
  const results: GeneratedMove[] = [];
  const seenSignatures = new Set<string>();

  // Group rack tiles by letter index (0..31) and blanks
  const letterBuckets: RackTile[][] = Array.from({ length: 32 }, () => []);
  const blankBucket: RackTile[] = [];
  for (const tile of rack) {
    if (tile.isBlank) {
      blankBucket.push(tile);
    } else {
      const idx = letterToIndex(tile.letter);
      if (idx >= 0) letterBuckets[idx].push(tile);
    }
  }

  const runPass = (grid: BoardGrid, transposed: boolean) => {
    // Precompute vertical cross-check masks & vertical base score sums for all empty cells
    const crossMasks: Uint32Array[] = Array.from(
      { length: BOARD_SIZE },
      () => new Uint32Array(BOARD_SIZE),
    );
    const crossBaseScores: Int16Array[] = Array.from(
      { length: BOARD_SIZE },
      () => new Int16Array(BOARD_SIZE),
    );
    const hasCrossNeighbor: Uint8Array[] = Array.from(
      { length: BOARD_SIZE },
      () => new Uint8Array(BOARD_SIZE),
    );

    for (let r = 0; r < BOARD_SIZE; r++) {
      for (let c = 0; c < BOARD_SIZE; c++) {
        if (grid[r][c] !== null) continue;

        let upR = r - 1;
        while (upR >= 0 && grid[upR][c] !== null) upR--;
        let prefix = '';
        let basePts = 0;
        for (let k = upR + 1; k < r; k++) {
          const cell = grid[k][c]!;
          prefix += cell.letter;
          basePts += cell.points;
        }

        let downR = r + 1;
        let suffix = '';
        while (downR < BOARD_SIZE && grid[downR][c] !== null) {
          const cell = grid[downR][c]!;
          suffix += cell.letter;
          basePts += cell.points;
          downR++;
        }

        if (prefix.length === 0 && suffix.length === 0) {
          crossMasks[r][c] = 0xffffffff;
        } else {
          hasCrossNeighbor[r][c] = 1;
          crossBaseScores[r][c] = basePts;
          crossMasks[r][c] = dict.computeCrossCheckMask(prefix, suffix, maxTier);
        }
      }
    }

    // Mutable backtracking buffers for zero-churn traversal
    const stepTile: (RackTile | null)[] = new Array(BOARD_SIZE).fill(null);
    const stepLetterIdx = new Int8Array(BOARD_SIZE);
    const stepCol = new Int8Array(BOARD_SIZE);
    let placedCount = 0;

    const wordLetters: AzLetter[] = new Array(BOARD_SIZE);

    const recordCandidate = (row: number, startCol: number, wordLen: number) => {
      if (placedCount === 0 || wordLen < 2) return;

      // Compute exact score inline (both main word and any perpendicular cross-words)
      let mainLetterSum = 0;
      let mainWordMult = 1;
      let crossTotal = 0;

      let pCursor = 0;
      for (let offset = 0; offset < wordLen; offset++) {
        const c = startCol + offset;
        const realR = transposed ? c : row;
        const realC = transposed ? row : c;

        if (pCursor < placedCount && stepCol[pCursor] === c) {
          const usedTile = stepTile[pCursor]!;
          const baseLetterPts = usedTile.isBlank ? 0 : usedTile.points;
          const bonus = BONUS_LAYOUT[realR][realC];

          let letterMult = 1;
          let wordMult = 1;
          if (bonus === '2H') letterMult = 2;
          else if (bonus === '3H') letterMult = 3;
          else if (bonus === '2S' || bonus === 'STAR') wordMult = 2;
          else if (bonus === '3S') wordMult = 3;

          mainLetterSum += baseLetterPts * letterMult;
          mainWordMult *= wordMult;

          if (hasCrossNeighbor[row][c]) {
            crossTotal += (crossBaseScores[row][c] + baseLetterPts * letterMult) * wordMult;
          }
          pCursor++;
        } else {
          const existing = grid[row][c]!;
          mainLetterSum += existing.points;
        }
      }

      const bingo = placedCount === RACK_SIZE ? BINGO_BONUS : 0;
      const totalScore = mainLetterSum * mainWordMult + crossTotal + bingo;

      const placements: CandidatePlacement[] = new Array(placedCount);
      let sig = '';
      const usedTileIds = new Set<string>();

      for (let i = 0; i < placedCount; i++) {
        const c = stepCol[i];
        const tile = stepTile[i]!;
        const assigned = indexToLetter(stepLetterIdx[i]);
        const realR = transposed ? c : row;
        const realC = transposed ? row : c;
        placements[i] = {
          tileId: tile.id,
          row: realR,
          col: realC,
          assignedLetter: assigned,
          isBlank: tile.isBlank,
        };
        usedTileIds.add(tile.id);
        sig += `${realR},${realC}:${assigned}${tile.isBlank ? '*' : ''};`;
      }

      if (seenSignatures.has(sig)) return;
      seenSignatures.add(sig);

      const wordStr = wordLetters.slice(0, wordLen).join('');
      const remainingRack = rack.filter((t) => !usedTileIds.has(t.id));

      results.push({
        word: wordStr,
        direction: transposed ? 'V' : 'H',
        startRow: transposed ? startCol : row,
        startCol: transposed ? row : startCol,
        placements,
        score: totalScore,
        remainingRack,
      });
    };

    for (let r = 0; r < BOARD_SIZE; r++) {
      // On an empty board, only row 7 on the horizontal pass is needed (vertical is symmetric,
      // or we can run both passes for row 7). Running H only on empty board avoids 2x work.
      if (boardEmpty && (transposed || r !== CENTER_COORD)) continue;

      // Identify anchors on row `r`
      const isAnchor = new Uint8Array(BOARD_SIZE);
      for (let c = 0; c < BOARD_SIZE; c++) {
        if (grid[r][c] !== null) continue;
        if (boardEmpty) {
          if (r === CENTER_COORD && c === CENTER_COORD) isAnchor[c] = 1;
        } else {
          const adjLeft = c > 0 && grid[r][c - 1] !== null;
          const adjRight = c + 1 < BOARD_SIZE && grid[r][c + 1] !== null;
          if (adjLeft || adjRight || hasCrossNeighbor[r][c] === 1) {
            isAnchor[c] = 1;
          }
        }
      }

      const extendRight = (
        node: number,
        col: number,
        startCol: number,
        wordLen: number,
        anchorCol: number,
      ) => {
        if (col > anchorCol && (col === BOARD_SIZE || grid[r][col] === null)) {
          const tier = dict.wordTier[node];
          if (tier > 0 && tier <= maxTier) {
            recordCandidate(r, startCol, wordLen);
          }
        }
        if (col >= BOARD_SIZE) return;

        const existing = grid[r][col];
        if (existing !== null) {
          const lIdx = letterToIndex(existing.letter);
          const nextNode = dict.step(node, lIdx);
          if (nextNode >= 0) {
            wordLetters[wordLen] = existing.letter;
            extendRight(nextNode, col + 1, startCol, wordLen + 1, anchorCol);
          }
          return;
        }

        // Empty cell: intersect Trie edges with perpendicular cross-check mask
        const allowed = (dict.childMask[node] & crossMasks[r][col]) >>> 0;
        if (allowed === 0) return;

        for (let lIdx = 0; lIdx < 32; lIdx++) {
          if (((allowed >>> lIdx) & 1) === 0) continue;
          const nextNode = dict.step(node, lIdx);
          if (nextNode < 0) continue;

          // 1. Try regular tile if available
          const bucket = letterBuckets[lIdx];
          if (bucket.length > 0) {
            const tile = bucket.pop()!;
            stepTile[placedCount] = tile;
            stepLetterIdx[placedCount] = lIdx;
            stepCol[placedCount] = col;
            placedCount++;
            wordLetters[wordLen] = indexToLetter(lIdx);

            extendRight(nextNode, col + 1, startCol, wordLen + 1, anchorCol);

            placedCount--;
            bucket.push(tile);
          }

          // 2. Try blank tile if available
          if (blankBucket.length > 0) {
            const bTile = blankBucket.pop()!;
            stepTile[placedCount] = bTile;
            stepLetterIdx[placedCount] = lIdx;
            stepCol[placedCount] = col;
            placedCount++;
            wordLetters[wordLen] = indexToLetter(lIdx);

            extendRight(nextNode, col + 1, startCol, wordLen + 1, anchorCol);

            placedCount--;
            blankBucket.push(bTile);
          }
        }
      };

      const buildLeftPart = (
        node: number,
        limit: number,
        anchorCol: number,
        depth: number,
      ) => {
        const startCol = anchorCol - depth;
        // Shift currently chosen prefix cols so they sit at [anchorCol - depth .. anchorCol - 1]
        for (let i = 0; i < depth; i++) {
          stepCol[i] = startCol + i;
        }
        extendRight(node, anchorCol, startCol, depth, anchorCol);

        if (limit <= 0) return;
        const allowed = dict.childMask[node];
        if (allowed === 0) return;

        for (let lIdx = 0; lIdx < 32; lIdx++) {
          if (((allowed >>> lIdx) & 1) === 0) continue;
          const nextNode = dict.step(node, lIdx);
          if (nextNode < 0) continue;

          const bucket = letterBuckets[lIdx];
          if (bucket.length > 0) {
            const tile = bucket.pop()!;
            stepTile[placedCount] = tile;
            stepLetterIdx[placedCount] = lIdx;
            placedCount++;
            wordLetters[depth] = indexToLetter(lIdx);

            buildLeftPart(nextNode, limit - 1, anchorCol, depth + 1);

            placedCount--;
            bucket.push(tile);
          }

          if (blankBucket.length > 0) {
            const bTile = blankBucket.pop()!;
            stepTile[placedCount] = bTile;
            stepLetterIdx[placedCount] = lIdx;
            placedCount++;
            wordLetters[depth] = indexToLetter(lIdx);

            buildLeftPart(nextNode, limit - 1, anchorCol, depth + 1);

            placedCount--;
            blankBucket.push(bTile);
          }
        }
      };

      for (let anchorCol = 0; anchorCol < BOARD_SIZE; anchorCol++) {
        if (isAnchor[anchorCol] === 0) continue;

        if (anchorCol > 0 && grid[r][anchorCol - 1] !== null) {
          // Fixed left prefix made of existing tiles on the board
          let startCol = anchorCol - 1;
          while (startCol > 0 && grid[r][startCol - 1] !== null) startCol--;

          let node = 0;
          let len = 0;
          let validPrefix = true;
          for (let c = startCol; c < anchorCol; c++) {
            const cell = grid[r][c]!;
            const lIdx = letterToIndex(cell.letter);
            node = dict.step(node, lIdx);
            if (node < 0) {
              validPrefix = false;
              break;
            }
            wordLetters[len++] = cell.letter;
          }
          if (validPrefix) {
            extendRight(node, anchorCol, startCol, len, anchorCol);
          }
        } else {
          // Count empty non-anchor squares to the left of `anchorCol`
          let leftLimit = 0;
          let scan = anchorCol - 1;
          while (scan >= 0 && grid[r][scan] === null && isAnchor[scan] === 0) {
            leftLimit++;
            scan--;
          }
          buildLeftPart(0, leftLimit, anchorCol, 0);
        }
      }
    }
  };

  runPass(board, false);
  if (!boardEmpty) {
    runPass(transposeBoard(board), true);
  }

  return results;
}
