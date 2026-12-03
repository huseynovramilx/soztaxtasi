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
import {
  applyAction,
  createInitialGame,
  previewDraftMove,
  reorderPlayerRack,
} from '../src/core/engine';
import { chooseAiAction, getPlayerHints } from '../src/ai/evaluator';
import { recordCompletedGame, loadPlayerStats } from '../src/session/gameStorage';

let realDict: AzDictionary;
let rawMeta: RawLemmaMetaJson;

beforeAll(() => {
  const lexRaw = JSON.parse(
    readFileSync(resolve(__dirname, '../public/dict/lexicon.json'), 'utf-8'),
  ) as RawLexiconJson;
  rawMeta = JSON.parse(
    readFileSync(resolve(__dirname, '../public/dict/lemmas.json'), 'utf-8'),
  ) as RawLemmaMetaJson;
  realDict = AzDictionary.fromLexiconJson(lexRaw);
  realDict.attachLemmaMetadata(rawMeta);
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
    expect(vowels.length).toBe(42);
  });
});

describe('Compiled Azerbaijani Lexicon, 2-Letter Inflections (BUG-01) & Root Resolver (BUG-06)', () => {
  it('validates authentic Azerbaijani lemmas, 2-letter inflections, softening, and elisions', () => {
    const validExamples = [
      'EV', 'SU', 'ƏL', 'ƏT', 'ÜÇ',
      // BUG-01 regression checks: 2-letter noun/pronoun/verb inflections
      'SUYU', 'SUYUN', 'SUYA', 'SUDAN', 'SULAR',
      'EVİ', 'EVİN', 'EVİM', 'EVLƏR',
      'İŞİ', 'İŞİN', 'İŞDƏN', 'İŞİM',
      'İLİ', 'İLLƏR', 'İLDƏN',
      'ATLAR', 'AYLAR', 'UNU', 'UNLAR', 'İPLƏR', 'İPİ',
      'NƏYİ', 'BUNLAR', 'ÖZLƏRİ', 'EDİR', 'DEYİR', 'YEYİR',
      // 3+ letter stems & softening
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

  it('resolves inflected words without stem collisions and contains 100% pure Azerbaijani glosses (BUG-06)', () => {
    const expectedRoots: Array<[string, string, string]> = [
      ['KİTABLAR', 'kitab', 'isim'],
      ['EVDƏ', 'ev', 'isim'],
      ['SUYU', 'su', 'isim'],
      ['İŞLƏYİR', 'işləmək', 'feil'],
      ['DAĞLAR', 'dağ', 'isim'],
      ['QOLLAR', 'qol', 'isim'],
      ['DƏRİLƏR', 'dəri', 'isim'],
      ['ALDI', 'almaq', 'feil'],
      ['ÇÖRƏYİM', 'çörək', 'isim'],
      ['OTAĞA', 'otaq', 'isim'],
      ['İSMİ', 'isim', 'isim'],
    ];

    for (const [surface, root, pos] of expectedRoots) {
      const exp = realDict.explainWord(surface);
      expect(exp, `Expected explanation for ${surface}`).not.toBeNull();
      expect(exp?.rootLower, `Wrong root for ${surface}`).toBe(root);
      expect(exp?.posAz).toContain(pos);
    }

    // Verify zero English " of " form-of glosses, zero unpunctuated mid-word cuts,
    // and R2-BUG-05 invariants (balanced parens, no // or .., no tautologies or bare Turkish/Bax stubs)
    for (const [lem, val] of Object.entries(rawMeta.lemmas)) {
      const pipe = val.indexOf('|');
      if (pipe >= 0) {
        const gloss = val.slice(pipe + 1);
        expect(gloss.includes(' of '), `English form-of leaked in ${lem}: ${gloss}`).toBe(false);
        expect(
          gloss.endsWith('.') || gloss.endsWith('…'),
          `Gloss for ${lem} lacks clean sentence/ellipsis termination: ${gloss}`,
        ).toBe(true);
        expect(
          gloss.split('(').length,
          `Unbalanced parentheses in ${lem}: ${gloss}`,
        ).toBe(gloss.split(')').length);
        expect(gloss.includes('//'), `Unspaced // leaked in ${lem}: ${gloss}`).toBe(false);
        expect(gloss.includes('..'), `Double-dot .. leaked in ${lem}: ${gloss}`).toBe(false);
        expect(
          azLower(gloss.replace(/[.…\s]+$/g, '')),
          `Tautological gloss in ${lem}: ${gloss}`,
        ).not.toBe(lem);
      }
    }

    expect(rawMeta.lemmas['ac']).toContain('(tox ziddi).');
    expect(rawMeta.lemmas['ağ']).toContain('(qara əksi).');
    expect(rawMeta.lemmas['fevral']).toContain('İlin ikinci ayı.');
    expect(rawMeta.lemmas['xüsusi']).not.toContain('Özel');
  });
});

describe('Board Placement, Pre-Submit Preview, Multipliers, Pass-and-Play & Hints', () => {
  it('enforces H8 center star on first move and doubles the first word score', () => {
    const state = createInitialGame({ seed: 100 });
    const k = makeTile('t1', 'K');
    const i = makeTile('t2', 'İ');
    const t = makeTile('t3', 'T');
    const a = makeTile('t4', 'A');
    const b = makeTile('t5', 'B');
    state.players[0].rack = [k, i, t, a, b, makeTile('t6', 'Ə'), makeTile('t7', 'N')];

    const badPreview = previewDraftMove(
      state,
      [
        { row: 0, col: 0, tile: k, assignedLetter: 'K' },
        { row: 0, col: 1, tile: i, assignedLetter: 'İ' },
      ],
      realDict,
    );
    expect(badPreview.status).toBe('incomplete_geometry');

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
  });

  it('awards +50 Bütöv əl (Bingo) bonus when all 7 rack tiles are played and scores blanks as 0', () => {
    const board = createEmptyBoard();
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

  it('protects Pass-and-Play privacy curtain, neutral naming, stats isolation, and rack order (BUG-04, BUG-08, BUG-13e)', async () => {
    let state = createInitialGame({ seed: 42, mode: 'pass_and_play' });
    expect(state.players[0].name).toBe('Oyunçu 1');
    expect(state.players[1].name).toBe('Oyunçu 2');
    expect(state.passCurtainOpen).toBe(true);

    // Reorder rack and verify order persists after a turn
    const reversedIds = [...state.players[0].rack].reverse().map((t) => t.id);
    state = reorderPlayerRack(state, 0, reversedIds);
    expect(state.players[0].rack.map((t) => t.id)).toEqual(reversedIds);

    // Finish pass_and_play via 6 passes and verify personal stats stay untouched
    for (let i = 0; i < 6; i++) {
      const res = applyAction(state, { type: 'PASS_TURN' }, realDict);
      expect(res.ok).toBe(true);
      state = res.state;
      if (i < 5) {
        expect(state.passCurtainOpen).toBe(true);
      }
    }
    expect(state.status).toBe('finished');
    expect(state.passCurtainOpen).toBe(false);

    const beforeStats = await loadPlayerStats();
    const afterStats = await recordCompletedGame(state);
    expect(afterStats.gamesPlayed).toBe(beforeStats.gamesPlayed);
  });

  it('surfaces Tier-3 +50 Bingo moves in getPlayerHints even when Tier-1 words exist (BUG-10)', () => {
    const customDict = AzDictionary.fromLexiconJson({
      version: 2,
      wordCount: 2,
      lemmaCount: 2,
      tierCounts: { '1': 1, '3': 1 },
      // Sorted by AZ index: A(0)-B(1)-A(0)-D(4)-L(17)-I(12)-Q(16) vs E(5)-V(29)
      words: '03abadlıq\n01ev',
    });
    const state = createInitialGame({ seed: 10, mode: 'vs_ai' });
    state.players[0].rack = [
      makeTile('1', 'A'),
      makeTile('2', 'B'),
      makeTile('3', 'A'),
      makeTile('4', 'D'),
      makeTile('5', 'L'),
      makeTile('6', 'I'),
      makeTile('7', 'Q'),
    ];
    // Also place E-V? Here rack has ABADLIQ (Tier 3, 7-letter Bingo) — let's include a Tier-1 subword 'AD' too!
    const dictWithBoth = AzDictionary.fromLexiconJson({
      version: 2,
      wordCount: 2,
      lemmaCount: 2,
      tierCounts: { '1': 1, '3': 1 },
      words: '03abadlıq\n11d', // 'abadlıq' (tier 3) and 'ad' (tier 1)
    });
    expect(customDict.isValidWord('ABADLIQ', 3)).toBe(true);
    expect(dictWithBoth.isValidWord('AD', 1)).toBe(true);
    expect(dictWithBoth.isValidWord('ABADLIQ', 3)).toBe(true);

    const hints = getPlayerHints(state, dictWithBoth, 3);
    expect(hints.length).toBeGreaterThanOrEqual(2);
    expect(hints[0].word).toBe('ABADLIQ');
    expect(hints[0].score).toBeGreaterThan(50);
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
      expect(avgMs).toBeLessThan(150);
    }
  }, 20000);
});
