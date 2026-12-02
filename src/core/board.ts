/**
 * 15x15 Scrabble board layout, bonus multipliers, placement geometry, and scoring extraction.
 */

import type { AzLetter, RackTile } from './alphabet';

export const BOARD_SIZE = 15;
export const CENTER_COORD = 7; // (7, 7) = H8
export const RACK_SIZE = 7;
export const BINGO_BONUS = 50; // "Bütöv əl" bonus for playing all 7 rack tiles

export type BonusType = '3S' | '2S' | '3H' | '2H' | 'STAR' | null;

export interface PlacedBoardTile {
  id: string;
  letter: AzLetter;
  points: number; // 0 if isBlank === true
  isBlank: boolean;
  turnPlaced: number;
}

export type BoardGrid = (PlacedBoardTile | null)[][];

export interface DraftPlacement {
  row: number;
  col: number;
  tile: RackTile;
  assignedLetter: AzLetter;
}

export interface WordCellCoord {
  row: number;
  col: number;
  letter: AzLetter;
  isNew: boolean;
  isBlank: boolean;
  basePoints: number;
  bonus: BonusType;
}

export interface ScoredWord {
  word: string; // Uppercase AzLetter sequence, e.g. "KİTABLAR"
  direction: 'H' | 'V';
  cells: WordCellCoord[];
  score: number;
}

export type PlacementErrorCode =
  | 'EMPTY_PLACEMENT'
  | 'OUT_OF_BOUNDS'
  | 'CELL_OCCUPIED'
  | 'NOT_COLLINEAR'
  | 'HAS_GAPS'
  | 'MUST_COVER_CENTER'
  | 'NOT_CONNECTED'
  | 'SINGLE_LETTER_WORD';

export interface PlacementAnalysis {
  validGeometry: boolean;
  errorCode?: PlacementErrorCode;
  errorMessageAz?: string;
  words: ScoredWord[];
  bingoBonus: number;
  totalScore: number;
}

const TRIPLE_WORD_COORDS = [
  [0, 0], [0, 7], [0, 14],
  [7, 0], [7, 14],
  [14, 0], [14, 7], [14, 14],
] as const;

const DOUBLE_WORD_COORDS = [
  [1, 1], [2, 2], [3, 3], [4, 4],
  [1, 13], [2, 12], [3, 11], [4, 10],
  [13, 1], [12, 2], [11, 3], [10, 4],
  [13, 13], [12, 12], [11, 11], [10, 10],
] as const;

const TRIPLE_LETTER_COORDS = [
  [1, 5], [1, 9],
  [5, 1], [5, 5], [5, 9], [5, 13],
  [9, 1], [9, 5], [9, 9], [9, 13],
  [13, 5], [13, 9],
] as const;

const DOUBLE_LETTER_COORDS = [
  [0, 3], [0, 11],
  [2, 6], [2, 8],
  [3, 0], [3, 7], [3, 14],
  [6, 2], [6, 6], [6, 8], [6, 12],
  [7, 3], [7, 11],
  [8, 2], [8, 6], [8, 8], [8, 12],
  [11, 0], [11, 7], [11, 14],
  [12, 6], [12, 8],
  [14, 3], [14, 11],
] as const;

export const BONUS_LAYOUT: readonly (readonly BonusType[])[] = (() => {
  const grid: BonusType[][] = Array.from({ length: BOARD_SIZE }, () =>
    Array<BonusType>(BOARD_SIZE).fill(null),
  );
  for (const [r, c] of TRIPLE_WORD_COORDS) grid[r][c] = '3S';
  for (const [r, c] of DOUBLE_WORD_COORDS) grid[r][c] = '2S';
  for (const [r, c] of TRIPLE_LETTER_COORDS) grid[r][c] = '3H';
  for (const [r, c] of DOUBLE_LETTER_COORDS) grid[r][c] = '2H';
  grid[CENTER_COORD][CENTER_COORD] = 'STAR'; // Acts as 2S (Double Word) on first use
  return grid;
})();

export function createEmptyBoard(): BoardGrid {
  return Array.from({ length: BOARD_SIZE }, () =>
    Array<PlacedBoardTile | null>(BOARD_SIZE).fill(null),
  );
}

export function cloneBoard(board: BoardGrid): BoardGrid {
  return board.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
}

export function isBoardEmpty(board: BoardGrid): boolean {
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      if (board[r][c] !== null) return false;
    }
  }
  return true;
}

export function formatCoord(row: number, col: number): string {
  const colChar = String.fromCharCode(65 + col);
  return `${colChar}${row + 1}`;
}

function scoreWordCells(cells: WordCellCoord[]): number {
  let letterSum = 0;
  let wordMultiplier = 1;
  for (const cell of cells) {
    let letterPts = cell.basePoints;
    if (cell.isNew) {
      if (cell.bonus === '2H') letterPts *= 2;
      else if (cell.bonus === '3H') letterPts *= 3;
      else if (cell.bonus === '2S' || cell.bonus === 'STAR') wordMultiplier *= 2;
      else if (cell.bonus === '3S') wordMultiplier *= 3;
    }
    letterSum += letterPts;
  }
  return letterSum * wordMultiplier;
}

/**
 * Analyze geometric legality, connectivity, formed words, and turn score for draft placements.
 */
export function analyzePlacements(
  board: BoardGrid,
  drafts: readonly DraftPlacement[],
): PlacementAnalysis {
  if (drafts.length === 0) {
    return {
      validGeometry: false,
      errorCode: 'EMPTY_PLACEMENT',
      errorMessageAz: 'Taxtaya ən azı bir hərf qoyun.',
      words: [],
      bingoBonus: 0,
      totalScore: 0,
    };
  }

  const draftMap = new Map<string, DraftPlacement>();
  for (const d of drafts) {
    if (d.row < 0 || d.row >= BOARD_SIZE || d.col < 0 || d.col >= BOARD_SIZE) {
      return {
        validGeometry: false,
        errorCode: 'OUT_OF_BOUNDS',
        errorMessageAz: 'Hərf taxtanın hüdudlarından kənardadır.',
        words: [],
        bingoBonus: 0,
        totalScore: 0,
      };
    }
    const key = `${d.row},${d.col}`;
    if (board[d.row][d.col] !== null || draftMap.has(key)) {
      return {
        validGeometry: false,
        errorCode: 'CELL_OCCUPIED',
        errorMessageAz: 'Seçilmiş xana artıq doludur.',
        words: [],
        bingoBonus: 0,
        totalScore: 0,
      };
    }
    draftMap.set(key, d);
  }

  const getCell = (
    r: number,
    c: number,
  ): { letter: AzLetter; points: number; isBlank: boolean; isNew: boolean } | null => {
    if (r < 0 || r >= BOARD_SIZE || c < 0 || c >= BOARD_SIZE) return null;
    const d = draftMap.get(`${r},${c}`);
    if (d) {
      return {
        letter: d.assignedLetter,
        points: d.tile.isBlank ? 0 : d.tile.points,
        isBlank: d.tile.isBlank,
        isNew: true,
      };
    }
    const existing = board[r][c];
    if (existing) {
      return {
        letter: existing.letter,
        points: existing.points,
        isBlank: existing.isBlank,
        isNew: false,
      };
    }
    return null;
  };

  const sameRow = drafts.every((d) => d.row === drafts[0].row);
  const sameCol = drafts.every((d) => d.col === drafts[0].col);

  if (!sameRow && !sameCol) {
    return {
      validGeometry: false,
      errorCode: 'NOT_COLLINEAR',
      errorMessageAz: 'Qoyulan hərflər eyni sətirdə və ya eyni sütunda olmalıdır.',
      words: [],
      bingoBonus: 0,
      totalScore: 0,
    };
  }

  const boardEmpty = isBoardEmpty(board);
  if (boardEmpty) {
    const coversCenter = drafts.some(
      (d) => d.row === CENTER_COORD && d.col === CENTER_COORD,
    );
    if (!coversCenter) {
      return {
        validGeometry: false,
        errorCode: 'MUST_COVER_CENTER',
        errorMessageAz: 'İlk söz mərkəzi ulduz (H8) xanasından keçməlidir.',
        words: [],
        bingoBonus: 0,
        totalScore: 0,
      };
    }
    if (drafts.length < 2) {
      return {
        validGeometry: false,
        errorCode: 'SINGLE_LETTER_WORD',
        errorMessageAz: 'Söz ən azı 2 hərfdən ibarət olmalıdır.',
        words: [],
        bingoBonus: 0,
        totalScore: 0,
      };
    }
  } else {
    // Must touch at least one already-committed board tile orthogonally
    let touchesExisting = false;
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const d of drafts) {
      for (const [dr, dc] of dirs) {
        const nr = d.row + dr;
        const nc = d.col + dc;
        if (nr >= 0 && nr < BOARD_SIZE && nc >= 0 && nc < BOARD_SIZE && board[nr][nc] !== null) {
          touchesExisting = true;
          break;
        }
      }
      if (touchesExisting) break;
    }
    if (!touchesExisting) {
      return {
        validGeometry: false,
        errorCode: 'NOT_CONNECTED',
        errorMessageAz: 'Yeni hərflər taxtadakı mövcud hərflərə bitişik olmalıdır.',
        words: [],
        bingoBonus: 0,
        totalScore: 0,
      };
    }
  }

  // Determine primary axis ('H' if horizontal, 'V' if vertical)
  let primaryAxis: 'H' | 'V' = 'H';
  if (drafts.length > 1) {
    primaryAxis = sameRow ? 'H' : 'V';
  } else {
    const d0 = drafts[0];
    const hasHorizNeighbor =
      getCell(d0.row, d0.col - 1) !== null || getCell(d0.row, d0.col + 1) !== null;
    primaryAxis = hasHorizNeighbor ? 'H' : 'V';
  }

  // Check contiguity along primary axis between min and max draft coordinates
  if (primaryAxis === 'H') {
    const row = drafts[0].row;
    const cols = drafts.map((d) => d.col);
    const minC = Math.min(...cols);
    const maxC = Math.max(...cols);
    for (let c = minC; c <= maxC; c++) {
      if (getCell(row, c) === null) {
        return {
          validGeometry: false,
          errorCode: 'HAS_GAPS',
          errorMessageAz: 'Sözün hərfləri arasında boş xana qala bilməz.',
          words: [],
          bingoBonus: 0,
          totalScore: 0,
        };
      }
    }
  } else {
    const col = drafts[0].col;
    const rows = drafts.map((d) => d.row);
    const minR = Math.min(...rows);
    const maxR = Math.max(...rows);
    for (let r = minR; r <= maxR; r++) {
      if (getCell(r, col) === null) {
        return {
          validGeometry: false,
          errorCode: 'HAS_GAPS',
          errorMessageAz: 'Sözün hərfləri arasında boş xana qala bilməz.',
          words: [],
          bingoBonus: 0,
          totalScore: 0,
        };
      }
    }
  }

  const extractLineWord = (
    seedRow: number,
    seedCol: number,
    axis: 'H' | 'V',
  ): ScoredWord | null => {
    const dr = axis === 'V' ? 1 : 0;
    const dc = axis === 'H' ? 1 : 0;
    let r = seedRow;
    let c = seedCol;
    while (getCell(r - dr, c - dc) !== null) {
      r -= dr;
      c -= dc;
    }
    const cells: WordCellCoord[] = [];
    while (true) {
      const info = getCell(r, c);
      if (!info) break;
      cells.push({
        row: r,
        col: c,
        letter: info.letter,
        isNew: info.isNew,
        isBlank: info.isBlank,
        basePoints: info.points,
        bonus: BONUS_LAYOUT[r][c],
      });
      r += dr;
      c += dc;
    }
    if (cells.length < 2) return null;
    return {
      word: cells.map((cell) => cell.letter).join(''),
      direction: axis,
      cells,
      score: scoreWordCells(cells),
    };
  };

  const words: ScoredWord[] = [];
  const mainWord = extractLineWord(drafts[0].row, drafts[0].col, primaryAxis);
  if (mainWord) {
    words.push(mainWord);
  }

  const crossAxis: 'H' | 'V' = primaryAxis === 'H' ? 'V' : 'H';
  const sortedDrafts = [...drafts].sort((a, b) =>
    a.row !== b.row ? a.row - b.row : a.col - b.col,
  );
  for (const d of sortedDrafts) {
    const crossWord = extractLineWord(d.row, d.col, crossAxis);
    if (crossWord) {
      words.push(crossWord);
    }
  }

  if (words.length === 0) {
    return {
      validGeometry: false,
      errorCode: 'SINGLE_LETTER_WORD',
      errorMessageAz: 'Söz ən azı 2 hərfdən ibarət olmalıdır.',
      words: [],
      bingoBonus: 0,
      totalScore: 0,
    };
  }

  const bingoBonus = drafts.length === RACK_SIZE ? BINGO_BONUS : 0;
  const wordScoreSum = words.reduce((acc, w) => acc + w.score, 0);

  return {
    validGeometry: true,
    words,
    bingoBonus,
    totalScore: wordScoreSum + bingoBonus,
  };
}
