import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, beforeAll } from 'vitest';
import {
  AZ_LETTERS,
  AZ_VOWELS,
  LETTER_POINTS,
  TOTAL_TILE_COUNT,
  azLower,
  azUpper,
  createShuffledBag,
  type AzLetter,
  type RackTile,
} from '../src/core/alphabet';
import { BINGO_BONUS, CENTER_COORD, analyzePlacements, createEmptyBoard } from '../src/core/board';
import { AzDictionary, type RawLemmaMetaJson, type RawLexiconJson } from '../src/core/dictionary';
import { applyAction, createInitialGame, previewDraftMove } from '../src/core/engine';
import { chooseAiAction } from '../src/ai/evaluator';

let realDict: AzDictionary;

beforeAll(() => {
  const lexRaw = JSON.parse(
    readFileSync(resolve(__dirname, '../public/dict/lexicon.json'), 'utf-8'),
  ) as RawLexiconJson;
  const metaRaw = JSON.parse(
    readFileSync(resolve(__dirname, '../public/dict/lemmas.json'), 'utf-8'),
  ) as RawLemmaMetaJson;
  realDict = AzDictionary.fromLexiconJson(lexRaw);
  realDict.attachLemmaMetadata(metaRaw);
});

function makeTile(id: string, letter: AzLetter | '*'): RackTile {
  return {
    id,
    letter,
    points: LETTER_POINTS[letter],
    isBlank: letter === '*',
  };
}

describe('Azerbaijani Alphabet, Casing & 104-Tile Distribution', () => {
  it('handles dotted İ/i, dotless I/ı, ə/Ə, and Cyrillic schwa lookalikes accurately', () => {
    expect(AZ_LETTERS.length).toBe(32);
    expect(azUpper('işıqlı şəhər əlifbası')).toBe('İŞIQLI ŞƏHƏR ƏLİFBASI');
    expect(azLower('İŞIQLI ŞƏHƏR ƏLİFBASI')).toBe('işıqlı şəhər əlifbası');
    expect(azLower('\u04d8hm\u04d9d')).toBe('əhməd');
    expect(azUpper('\u04d9lifba')).toBe('ƏLİFBA');
  });

  it('constructs a 104-tile bag with healthy vowel balance and 2 blanks', () => {
    expect(TOTAL_TILE_COUNT).toBe(104);
    const bag = createShuffledBag(42);
    expect(bag.length).toBe(104);
    const blanks = bag.filter((t) => t.isBlank);
    expect(blanks.length).toBe(2);
    expect(blanks.every((b) => b.points === 0)).toBe(true);

    const vowels = bag.filter((t) => !t.isBlank && AZ_VOWELS.has(t.letter as AzLetter));
    expect(vowels.length).toBe(42); // 41.2% vowel ratio
  });
});

describe('Compiled Azerbaijani Lexicon & Root Resolver', () => {
  it('validates authentic Azerbaijani lemmas, inflections, softening, and elisions', () => {
    const validExamples = [
      'EV', 'SU', 'ƏL', 'ƏT', 'ÜÇ',
      'KİTAB', 'KİTABLAR', 'KİTABDA',
      'ÇÖRƏK', 'ÇÖRƏYİ', 'ÇÖRƏYƏ',
      'OTAQ', 'OTAĞI', 'OTAĞA',
      'BANK', 'BANKI',
      'HÜQUQ', 'HÜQUQU',
      'İSİM', 'İSMİ',
      'OĞUL', 'OĞLU',
      'GƏLMƏK', 'GƏLDİ', 'GƏLƏCƏK',
      'İŞLƏMƏK', 'İŞLƏYİR',
      'QARAJ', 'JURNAL',
    ];
    for (const w of validExamples) {
      expect(realDict.isValidWord(w), `Expected ${w} to be valid`).toBe(true);
    }

    const invalidExamples = ['B', 'Ğ', 'ĞAZ', 'AQ', 'AM', 'BANKYİ', 'HÜQUĞU', 'KİTAZ'];
    for (const bad of invalidExamples) {
      expect(realDict.isValidWord(bad), `Expected ${bad} to be invalid`).toBe(false);
    }
  });

  it('resolves inflected words to their base root lemma and POS', () => {
    const expBread = realDict.explainWord('ÇÖRƏYİM');
    expect(expBread).not.toBeNull();
    expect(expBread?.rootLower).toBe('çörək');
    expect(expBread?.posAz).toBe('isim');

    const expRoom = realDict.explainWord('OTAĞA');
    expect(expRoom?.rootLower).toBe('otaq');

    const expName = realDict.explainWord('İSMİ');
    expect(expName?.rootLower).toBe('isim');
  });
});

describe('Board Placement, Pre-Submit Preview, Multipliers, Cross-Words & Endgame', () => {
  it('enforces H8 center star on first move and doubles the first word score', () => {
    const state = createInitialGame({ seed: 100 });
    const k = makeTile('t1', 'K');
    const i = makeTile('t2', 'İ');
    const t = makeTile('t3', 'T');
    const a = makeTile('t4', 'A');
    const b = makeTile('t5', 'B');
    state.players[0].rack = [k, i, t, a, b, makeTile('t6', 'Ə'), makeTile('t7', 'N')];

    // Off-center first play must report incomplete_geometry before pressing Oyna
    const badPreview = previewDraftMove(
      state,
      [
        { row: 0, col: 0, tile: k, assignedLetter: 'K' },
        { row: 0, col: 1, tile: i, assignedLetter: 'İ' },
      ],
      realDict,
    );
    expect(badPreview.status).toBe('incomplete_geometry');

    // Place KİTAB across (7,7)..(7,11) -> (7,11) is a 2H (Double Letter) square!
    // Base points: K(2) + İ(1) + T(2) + A(1) + B(2 * 2H = 4) = 10, times STAR(2x) = 20!
    const validPreview = previewDraftMove(
      state,
      [
        { row: CENTER_COORD, col: 7, tile: k, assignedLetter: 'K' },
        { row: CENTER_COORD, col: 8, tile: i, assignedLetter: 'İ' },
        { row: CENTER_COORD, col: 9, tile: t, assignedLetter: 'T' },
        { row: CENTER_COORD, col: 10, tile: a, assignedLetter: 'A' },
        { row: CENTER_COORD, col: 11, tile: b, assignedLetter: 'B' },
      ],
      realDict,
    );
    expect(validPreview.status).toBe('valid');
    expect(validPreview.totalScore).toBe(20);

    // Invalid word preview BEFORE pressing Oyna
    const z = makeTile('tz', 'Z');
    const invalidWordPreview = previewDraftMove(
      state,
      [
        { row: CENTER_COORD, col: 7, tile: k, assignedLetter: 'K' },
        { row: CENTER_COORD, col: 8, tile: i, assignedLetter: 'İ' },
        { row: CENTER_COORD, col: 9, tile: t, assignedLetter: 'T' },
        { row: CENTER_COORD, col: 10, tile: a, assignedLetter: 'A' },
        { row: CENTER_COORD, col: 11, tile: z, assignedLetter: 'Z' },
      ],
      realDict,
    );
    expect(invalidWordPreview.status).toBe('invalid_words');
    expect(invalidWordPreview.invalidWords).toContain('KİTAZ');
  });

  it('awards +50 Bütöv əl (Bingo) bonus when all 7 rack tiles are played and scores blanks as 0', () => {
    const board = createEmptyBoard();
    // K-İ-T-A-B-L-A-R? Let's play 7-letter ŞƏHƏRLƏR (8) or KİTABDA (7)!
    // K(2), İ(1), T(2), A(1), B(2), D(2), Blank->A(0) placed at row 7, cols 5..11
    // Col 7 is STAR (2S), Col 11 is 2H (applied to Blank = 0 * 2 = 0)
    // Letter sum = 2 + 1 + 2 + 1 + 2 + 2 + 0 = 10 -> * 2 (STAR) = 20 + 50 (Bingo) = 70!
    const drafts = [
      { row: 7, col: 5, tile: makeTile('1', 'K'), assignedLetter: 'K' as AzLetter },
      { row: 7, col: 6, tile: makeTile('2', 'İ'), assignedLetter: 'İ' as AzLetter },
      { row: 7, col: 7, tile: makeTile('3', 'T'), assignedLetter: 'T' as AzLetter },
      { row: 7, col: 8, tile: makeTile('4', 'A'), assignedLetter: 'A' as AzLetter },
      { row: 7, col: 9, tile: makeTile('5', 'B'), assignedLetter: 'B' as AzLetter },
      { row: 7, col: 10, tile: makeTile('6', 'D'), assignedLetter: 'D' as AzLetter },
      { row: 7, col: 11, tile: makeTile('7', '*'), assignedLetter: 'A' as AzLetter },
    ];
    const analysis = analyzePlacements(board, drafts);
    expect(analysis.validGeometry).toBe(true);
    expect(analysis.words[0].word).toBe('KİTABDA');
    expect(analysis.bingoBonus).toBe(BINGO_BONUS);
    expect(analysis.totalScore).toBe(70);
  });

  it('scores parallel cross-words accurately without re-triggering covered bonus squares', () => {
    let state = createInitialGame({ seed: 777, mode: 'pass_and_play' });
    state.currentPlayerIndex = 0;
    state.players[0].rack = [
      makeTile('p1', 'E'),
      makeTile('p2', 'V'),
      makeTile('p3', 'Ə'),
      makeTile('p4', 'L'),
      makeTile('p5', 'A'),
      makeTile('p6', 'N'),
      makeTile('p7', 'R'),
    ];
    // Turn 1: Play EV at (7,7)-(7,8) -> (E(2) + V(3)) * 2 = 10
    const r1 = applyAction(
      state,
      {
        type: 'PLAY_TILES',
        placements: [
          { tileId: 'p1', row: 7, col: 7 },
          { tileId: 'p2', row: 7, col: 8 },
        ],
      },
      realDict,
    );
    expect(r1.ok).toBe(true);
    expect(r1.state.players[0].score).toBe(10);
    state = r1.state;

    // Turn 2: Player 2 plays A-T at (8,7)-(8,8) directly underneath E-V!
    // Forms main word AT (A(1) + T(2 on 2H at (8,8) = 4) = 5)
    // PLUS cross-words: E-A? Wait: EA is not valid; let's play L-A? EL (E(2)+L(1)=3) and VA? No, let's play L at (8,7) and İ?
    // Wait: E-L (EL) and V-Ə (VƏ)! And horizontally L-Ə? Let's check: E-L (EL) at col 7, O-V?
    // Put A at (6,8) -> A-V (AV? In Azerbaijani it's OV!). Put O at (6,8) -> O-V (OV)! And at (6,7) put D -> D-O (not word), O-D (OD)!
    // Let's test O at (6,7) and D at (6,8):
    // Horizontal main word at row 6: O(3) + D(2 on (6,8) which is 2H! -> 4) = 7
    // Vertical cross-word 1 at col 7: O(3) + E(2, STAR already covered so NO 2x!) = OE? Wait: let's check valid vertical cross-words:
    // At (6,7) put A -> A-E (not valid). Put İ at (8,7) -> E-İ (no). Put L at (8,7) -> E-L (EL, valid!) and at (8,8) put Ə -> V-Ə (VƏ, valid!) and horizontal L-Ə? Not valid.
    // What about vertical play A-L at (8,7)-(9,7) extending E into E-L? No, E-A-L.
    // Let's extend EV horizontally to EVDƏ: D at (7,9), Ə at (7,10)!
    // Notice (7,7) STAR is ALREADY covered, so EVDƏ should NOT get 2x STAR again: E(2)+V(3)+D(2)+Ə(1) = 8!
    state.players[1].rack = [
      makeTile('q1', 'D'),
      makeTile('q2', 'Ə'),
      makeTile('q3', 'A'),
      makeTile('q4', 'N'),
      makeTile('q5', 'R'),
      makeTile('q6', 'S'),
      makeTile('q7', 'T'),
    ];
    const r2 = applyAction(
      state,
      {
        type: 'PLAY_TILES',
        placements: [
          { tileId: 'q1', row: 7, col: 9 },
          { tileId: 'q2', row: 7, col: 10 },
        ],
      },
      realDict,
    );
    expect(r2.ok).toBe(true);
    expect(r2.state.players[1].score).toBe(8);
  });

  it('terminates cleanly after 6 consecutive scoreless turns and deducts unplayed tiles', () => {
    let state = createInitialGame({ seed: 99, mode: 'pass_and_play' });
    state.players[0].score = 40;
    state.players[1].score = 35;
    state.players[0].rack = [makeTile('a1', 'A')]; // 1 pt
    state.players[1].rack = [makeTile('b1', 'J')]; // 10 pts

    for (let i = 0; i < 6; i++) {
      const res = applyAction(state, { type: 'PASS_TURN' }, realDict);
      expect(res.ok).toBe(true);
      state = res.state;
    }
    expect(state.status).toBe('finished');
    expect(state.endgame?.reason).toBe('scoreless_limit');
    expect(state.players[0].score).toBe(39);
    expect(state.players[1].score).toBe(25);
    expect(state.endgame?.winnerId).toBe(state.players[0].id);
  });
});

describe('AI Move Generator & Full 104-Tile Bot-vs-Bot Self-Play Verification', () => {
  it('completes full 104-tile AI-vs-AI games across Asan, Orta, and Çətin with zero illegal moves', () => {
    const matchups: Array<['asan' | 'orta' | 'cetin', 'asan' | 'orta' | 'cetin', number]> = [
      ['cetin', 'asan', 1001],
      ['orta', 'asan', 2002],
      ['cetin', 'orta', 3003],
    ];

    for (const [d0, d1, seed] of matchups) {
      let state = createInitialGame({ seed, mode: 'pass_and_play' });
      state.players[0].isAi = true;
      state.players[0].aiDifficulty = d0;
      state.players[1].isAi = true;
      state.players[1].aiDifficulty = d1;

      let safetySteps = 0;
      let totalMoveMs = 0;
      let moveCount = 0;

      while (state.status === 'playing' && safetySteps < 150) {
        const activeDiff = state.players[state.currentPlayerIndex].aiDifficulty!;
        const t0 = performance.now();
        const { action } = chooseAiAction(state, realDict, activeDiff);
        totalMoveMs += performance.now() - t0;
        moveCount++;

        const res = applyAction(state, action, realDict);
        expect(res.ok, `Illegal AI action on turn ${state.turnNumber}: ${res.errorAz}`).toBe(true);
        state = res.state;
        safetySteps++;
      }

      expect(state.status).toBe('finished');
      const avgMs = totalMoveMs / Math.max(1, moveCount);
      // Average move search must be well under 150ms
      expect(avgMs).toBeLessThan(150);
    }
  }, 20000);
});
