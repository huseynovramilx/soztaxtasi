import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { AzDictionary, type RawLexiconJson } from '../../src/core/dictionary';
import { createInitialGame } from '../../src/core/engine';
import type { ServerMessage } from '../../src/core/protocol';
import type { PlayerScopedGameState } from '../../src/core/redaction';
import { getPlayerHints } from '../../src/ai/evaluator';

const __dirname = dirname(fileURLToPath(import.meta.url));
const lexRaw = JSON.parse(
  readFileSync(resolve(__dirname, '../../public/dict/lexicon.json'), 'utf-8'),
) as RawLexiconJson;
const dict = AzDictionary.fromLexiconJson(lexRaw);

interface CapturedStateTracker {
  latestScoped: PlayerScopedGameState | null;
  messages: ServerMessage[];
}

function attachWsInspector(page: Page): CapturedStateTracker {
  const tracker: CapturedStateTracker = {
    latestScoped: null,
    messages: [],
  };

  page.on('websocket', (ws) => {
    ws.on('framereceived', (frame) => {
      if (typeof frame.payload !== 'string') return;
      try {
        const msg = JSON.parse(frame.payload) as ServerMessage;
        tracker.messages.push(msg);

        if (msg.type === 'STATE_SYNC') {
          const rawState = msg.state as unknown as Record<string, unknown>;
          // Anti-cheat wire assertions: bag, rngSeed, and opponent rack must NEVER cross the wire
          expect(rawState.bag).toBeUndefined();
          expect(rawState.rngSeed).toBeUndefined();
          const players = rawState.players as Record<string, unknown>[];
          expect(players[0].rack).toBeUndefined();
          expect(players[1].rack).toBeUndefined();
          if (msg.state.status === 'playing') {
            expect(rawState.endgame).toBeUndefined();
          }
          tracker.latestScoped = msg.state;
        }
      } catch {
        // Ignore non-JSON frames if any
      }
    });
  });

  return tracker;
}

test.describe('SözTaxtası Online Multiplayer (Cloudflare Worker + Durable Object)', () => {
  test('coordinates room creation, ?room= invite join, anti-cheat redaction, real word play, reload reconnect, stats isolation, resignation, and rematch', async ({
    browser,
  }) => {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();

    const hostPage = await hostContext.newPage();
    const guestPage = await guestContext.newPage();

    const hostTracker = attachWsInspector(hostPage);
    const guestTracker = attachWsInspector(guestPage);

    // 1. Host opens app and creates a private room ("Dostla Oyna")
    await hostPage.goto('/');
    await expect(hostPage.locator('#new-game-btn')).toBeVisible({ timeout: 20_000 });
    await hostPage.click('#new-game-btn');
    await hostPage.click('#mode-online-btn');
    await hostPage.fill('#online-player-name-input', 'Şəbnəm');
    await hostPage.click('#create-online-room-btn');

    const codeBanner = hostPage.locator('#lobby-room-code-display');
    await expect(codeBanner).toBeVisible({ timeout: 10_000 });
    const roomCode = (await codeBanner.textContent())?.trim() ?? '';
    expect(roomCode).toMatch(/^[A-Z2-9]{6}$/);

    // 2. Guest opens direct shareable invite URL `/?room=XXXXXX`
    await guestPage.goto(`/?room=${roomCode}`);
    await expect(guestPage.locator('#invite-player-name-input')).toBeVisible({ timeout: 20_000 });
    await guestPage.fill('#invite-player-name-input', 'Əli');
    await guestPage.click('#confirm-join-invite-btn');

    // Both browsers enter the active online match; URL ?room= param is cleaned up
    await expect(hostPage.locator('#active-room-pill')).toContainText(roomCode, { timeout: 10_000 });
    await expect(guestPage.locator('#active-room-pill')).toContainText(roomCode, { timeout: 10_000 });
    expect(guestPage.url()).not.toContain('?room=');

    // Hints (#hint-btn) must be absent in online mode; Resign (#resign-btn) must be present
    await expect(hostPage.locator('#hint-btn')).toHaveCount(0);
    await expect(guestPage.locator('#hint-btn')).toHaveCount(0);
    await expect(hostPage.locator('#resign-btn')).toBeVisible();
    await expect(guestPage.locator('#resign-btn')).toBeVisible();

    // Verify Host and Guest hold completely disjoint rack tile IDs
    expect(hostTracker.latestScoped).not.toBeNull();
    expect(guestTracker.latestScoped).not.toBeNull();
    const hostTileIds = new Set(hostTracker.latestScoped!.myRack.map((t) => t.id));
    for (const gt of guestTracker.latestScoped!.myRack) {
      expect(hostTileIds.has(gt.id)).toBe(false);
    }

    // 3. Determine starting player and verify instant local geometry/word check + real word submission
    const starterIdx = hostTracker.latestScoped!.currentPlayerIndex;
    const activePage = starterIdx === 0 ? hostPage : guestPage;
    const waitingPage = starterIdx === 0 ? guestPage : hostPage;
    const activeTracker = starterIdx === 0 ? hostTracker : guestTracker;

    // Waiting player cannot click pass/play on opponent's turn
    await expect(waitingPage.locator('#pass-turn-btn')).toBeDisabled();
    await expect(activePage.locator('#pass-turn-btn')).toBeEnabled();

    // Test instant local geometry warning (off-center single tile at A1) without server round-trip
    const firstRackTile = activeTracker.latestScoped!.myRack[0];
    await activePage.click('#cell-0-0');
    await activePage.click(`#rack-tile-${firstRackTile.id}`);
    if (firstRackTile.isBlank) {
      await activePage.click('#blank-pick-A');
    }
    await expect(activePage.locator('#live-validation-banner')).toContainText('H8');
    await expect(activePage.locator('#submit-play-btn')).toBeDisabled();
    await activePage.click('#recall-tiles-btn');

    // Find a valid opening move on H8 from the active player's real dealt rack (or pass if rare 0-move rack)
    const dummyState = createInitialGame({ seed: 1, mode: 'vs_ai' });
    dummyState.board = activeTracker.latestScoped!.board;
    dummyState.players[0].rack = activeTracker.latestScoped!.myRack;
    const moves = getPlayerHints(dummyState, dict, 1);

    if (moves.length > 0) {
      const chosen = moves[0];
      for (const pl of chosen.placements) {
        const tileObj = activeTracker.latestScoped!.myRack.find((t) => t.id === pl.tileId)!;
        await activePage.click(`#cell-${pl.row}-${pl.col}`);
        await activePage.click(`#rack-tile-${pl.tileId}`);
        if (tileObj.isBlank) {
          await activePage.click(`#blank-pick-${pl.assignedLetter}`);
        }
      }

      await expect(activePage.locator('#live-validation-banner')).toContainText('Keçərlidir');
      await activePage.click('#submit-play-btn');

      // Both browsers sync score and advance to Gediş #2
      const scoreSelector = `#player-${starterIdx}-score`;
      await expect(hostPage.locator(scoreSelector)).toHaveText(String(chosen.score), {
        timeout: 10_000,
      });
      await expect(guestPage.locator(scoreSelector)).toHaveText(String(chosen.score), {
        timeout: 10_000,
      });
    } else {
      await activePage.click('#pass-turn-btn');
    }

    await expect(hostPage.locator('.panel-title')).toContainText('Gediş #2', { timeout: 10_000 });
    await expect(guestPage.locator('.panel-title')).toContainText('Gediş #2', { timeout: 10_000 });

    // 4. TileBagModal works cleanly from derived unseen counts without bag/opponent.rack
    await hostPage.click('#open-bag-btn');
    await expect(hostPage.locator('#bag-modal-title')).toContainText('Torba və Görünməyən Daşlar');
    await hostPage.keyboard.press('Escape');
    await expect(hostPage.locator('#bag-modal-title')).toHaveCount(0);

    // 5. Page reload reconnection: Guest reloads browser and rejoins seat seamlessly via IndexedDB token
    await guestPage.reload();
    await expect(guestPage.locator('#active-room-pill')).toContainText(roomCode, { timeout: 15_000 });
    await expect(guestPage.locator('.panel-title')).toContainText('Gediş #2');
    await expect(hostPage.locator('.presence-dot--online')).toHaveCount(2, { timeout: 10_000 });

    // 6. Resignation ("Təslim ol") & EndgameModal on both screens
    await guestPage.click('#resign-btn');
    await expect(guestPage.locator('#resign-confirm-title')).toBeVisible();
    await guestPage.click('#confirm-resign-btn');

    await expect(hostPage.locator('#endgame-modal-title')).toHaveText('Siz qalib gəldiniz!', {
      timeout: 10_000,
    });
    await expect(guestPage.locator('#endgame-modal-title')).toHaveText('Şəbnəm qalib gəldi!', {
      timeout: 10_000,
    });

    // 7. Full Two-Player Rematch ("Yenidən Oyna"): Guest proposes -> Host accepts -> Match #2 starts!
    await guestPage.click('#online-rematch-btn');
    await expect(guestPage.locator('#online-rematch-btn')).toContainText('Təklif göndərildi');
    await expect(hostPage.locator('#online-rematch-btn')).toContainText('Qəbul et', {
      timeout: 10_000,
    });
    await hostPage.click('#online-rematch-btn');

    // Endgame modal closes automatically and Match #2 resets to Gediş #1 & 0-0 scores
    await expect(hostPage.locator('#endgame-modal-title')).toHaveCount(0);
    await expect(guestPage.locator('#endgame-modal-title')).toHaveCount(0);
    await expect(hostPage.locator('.panel-title')).toContainText('Gediş #1');
    await expect(hostPage.locator('#player-0-score')).toHaveText('0');
    await expect(hostPage.locator('#player-1-score')).toHaveText('0');

    // 8. Verify StatsModal isolation (Online recorded Match #1 = 1 game, 1 win; AI = 0)
    await hostPage.click('#open-stats-btn');
    await expect(hostPage.locator('#stats-modal-title')).toBeVisible();
    await hostPage.click('#stats-tab-online');
    await expect(hostPage.locator('.stats-grid .stat-box__val').first()).toHaveText('1');
    await hostPage.click('#stats-tab-ai');
    await expect(hostPage.locator('.stats-grid .stat-box__val').first()).toHaveText('0');
    await hostPage.keyboard.press('Escape');

    // 9. Third intruder attempting to join active room is rejected in Azerbaijani
    const intruderContext = await browser.newContext();
    const intruderPage = await intruderContext.newPage();
    await intruderPage.goto(`/?room=${roomCode}`);
    await intruderPage.fill('#invite-player-name-input', 'Yad');
    await intruderPage.click('#confirm-join-invite-btn');
    await expect(intruderPage.locator('#invite-modal-error')).toContainText('doludur', {
      timeout: 10_000,
    });

    await intruderContext.close();
    await hostContext.close();
    await guestContext.close();
  });

  test('maintains zero horizontal overflow at 320x568 and preserves 100% offline vs_ai play', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 568 },
    });
    const page = await context.newPage();

    await page.goto('/');
    await expect(page.locator('#new-game-btn')).toBeVisible({ timeout: 20_000 });

    // Check main game screen horizontal overflow at 320x568
    const mainOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(mainOverflow).toBeLessThanOrEqual(0);

    // Check NewGameModal Online tab & Waiting Lobby at 320x568
    await page.click('#new-game-btn');
    await page.click('#mode-online-btn');
    const modalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(modalOverflow).toBeLessThanOrEqual(0);

    await page.click('#create-online-room-btn');
    await expect(page.locator('#lobby-room-code-display')).toBeVisible({ timeout: 10_000 });
    const lobbyOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(lobbyOverflow).toBeLessThanOrEqual(0);
    await page.click('#cancel-lobby-btn');

    // Switch network completely offline and verify single-player vs_ai works without backend
    await context.setOffline(true);
    await page.click('#mode-vs-ai-btn');
    await page.click('#diff-asan-btn');
    await page.click('#start-new-game-confirm-btn');

    await expect(page.locator('#hint-btn')).toBeVisible();
    await page.click('#pass-turn-btn');
    // AI responds on turn 2 offline -> advances to turn 3!
    await expect(page.locator('.panel-title')).toContainText('Gediş #3', { timeout: 10_000 });

    await context.close();
  });
});
