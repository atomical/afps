import { expect, test } from '@playwright/test';
import { DRAW, hunt, joinMatch, requestJoin, startMatch, type Match } from './harness';

let match: Match;

test.beforeAll(async () => {
  match = await startMatch(['--max-players', '2']);
});

test.afterEach(async ({ browser }) => {
  await Promise.all(browser.contexts().map((context) => context.close()));
});

test.afterAll(async () => {
  await match?.stop();
});

test('one player kills the other, and both pages agree', async ({ browser }, testInfo) => {
  const wait = { timeout: 120_000 };
  const victim = await joinMatch(browser, match.pageUrl, 'Victim');
  const killer = await joinMatch(browser, match.pageUrl, 'Killer');

  // Each page receives the other player.
  await expect.poll(() => victim.view(killer.id), wait).toMatchObject({ health: 100, kills: 0 });
  await expect.poll(() => killer.view(victim.id), wait).toMatchObject({ health: 100, deaths: 0 });

  await hunt(killer.page, victim.id);
  await expect.poll(async () => (await victim.view(victim.id))?.deaths, wait).toBeGreaterThan(0);

  for (const { view } of [victim, killer]) {
    await expect.poll(async () => (await view(killer.id))?.kills, wait).toBeGreaterThan(0);
    await expect.poll(async () => (await view(victim.id))?.deaths, wait).toBeGreaterThan(0);
    expect(await view(killer.id)).toMatchObject({ deaths: 0 });
    expect(await view(victim.id)).toMatchObject({ kills: 0 });
  }

  // The match has two slots. A third player is told so, in words.
  const third = await requestJoin(browser, match.pageUrl, 'Third');
  await expect(third.getByText('Server full: all 2 player slots are taken').first()).toBeAttached(wait);

  if (DRAW) {
    for (const [name, page] of [['victim', victim.page], ['killer', killer.page], ['full', third]] as const) {
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
    }
  }
});
