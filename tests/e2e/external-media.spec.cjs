// This file is part of Moodle - http://moodle.org/
//
// Moodle is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// Moodle is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with Moodle.  If not, see <http://www.gnu.org/licenses/>.

// External media in the opaque package frame, in real engines, with the files this plugin
// ships: the vendored host and child bundles (js/exe_external_media) and the script that
// starts the host on the activity page (js/external_media_boot.js). No Moodle is needed:
// tests/e2e/external-media/activity.html lays the page out as view.php does, and the
// providers are answered by this spec, so nothing leaves the machine.
//
// Run with: npm run test:e2e:embed

const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const ACTIVITY = '/tests/e2e/external-media/activity.html';
const WATCH = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

/** Answer every provider with a page of our own, and keep what was asked of them. */
async function providers(page) {
    const asked = [];
    await page.context().route(/^https:\/\//, (route) => {
        asked.push(route.request().url());
        return route.fulfill({ contentType: 'text/html', body: '<title>provider</title>provider page' });
    });
    return asked;
}

const content = (page) => page.frameLocator('#exelearningobject');
const box = (page, index) => content(page).locator('[data-exe-embed-facade]').nth(index);
const player = (page) => page.locator('.exe-media-panel iframe');

/** The player lies exactly over an element of the package, once the page has laid it out. */
async function over(page, selector) {
    await expect(async () => {
        const anchor = await content(page).locator(selector).boundingBox();
        const rect = await player(page).boundingBox();
        for (const key of ['x', 'y', 'width', 'height']) {
            expect(Math.abs(rect[key] - anchor[key])).toBeLessThan(1.5);
        }
    }).toPass();
}

test('author scripts and theme styles run only in the opaque package document', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY);
    const root = content(page).locator('html');
    await expect(root).toHaveAttribute('data-package-origin', 'null');
    const accent = (el) => getComputedStyle(el).getPropertyValue('--package-accent').trim();
    expect(await root.evaluate(accent)).toBe('teal');
    expect(await page.locator('html').evaluate(accent)).toBe('');
    await expect(page.locator('html')).not.toHaveAttribute('data-package-origin');
});

test('the viewer opens a reader link without granting popup permission to the package', async ({ page, context }) => {
    await providers(page);
    await page.goto(ACTIVITY);
    await expect(page.locator('#exelearningobject')).not.toHaveAttribute('sandbox', /allow-popups|allow-same-origin/);
    const opened = context.waitForEvent('page');
    await content(page).getByRole('link', { name: 'Reference' }).click();
    const tab = await opened;
    await expect(tab).toHaveURL('https://example.org/reference');
    expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, '']);
    await tab.close();
});

test('the package asks no provider for anything until the learner does', async ({ page }) => {
    const asked = await providers(page);
    await page.goto(ACTIVITY);

    // A box where each of the four frames was. A provider's names the site and has a
    // button; the link to the provider's own page is the activity page's to offer.
    await expect(content(page).locator('[data-exe-embed-facade]')).toHaveCount(4);
    await expect(content(page).locator('iframe')).toHaveCount(0);
    await expect(box(page, 0).locator('button')).toHaveText('Play');
    await expect(box(page, 0)).toContainText('www.youtube.com');
    await expect(box(page, 0).locator('a')).toHaveCount(0);
    // A document is never handed to this page: its name, linked, and nothing to press.
    await expect(box(page, 3).locator('button')).toHaveCount(0);
    await expect(box(page, 3).locator('a')).toHaveText('local.pdf');
    await expect(box(page, 3).locator('a')).toHaveAttribute('href', /\/tests\/e2e\/external-media\/local\.pdf$/);
    await expect(page.locator('#exelearning-media')).toBeHidden();
    expect(asked).toEqual([]);
});

test('the site\'s default plays listed providers in their original slots, sandboxed', async ({ page }) => {
    const asked = await providers(page);
    await page.goto(ACTIVITY);

    const before = await page.locator('#exelearningobject').boundingBox();
    await box(page, 0).locator('button').click();

    // The address is this page's own doing: the privacy host, the id, and the author's start time.
    await expect(player(page)).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?/);
    await expect(player(page)).toHaveAttribute('src', /[?&]start=12(&|$)/);
    const sandbox = await player(page).getAttribute('sandbox');
    expect(sandbox).toContain('allow-same-origin');
    expect(sandbox).not.toMatch(/allow-top-navigation|allow-modals/);
    const slot = page.locator('.exe-media-inline');
    await expect(slot).toHaveAttribute('data-exe-media-open', 'true');
    await expect(slot).toBeVisible();
    await expect(page.locator('#exelearning-media')).toBeHidden();
    expect(await page.locator('#exelearningobject').boundingBox()).toEqual(before);
    const anchor = await box(page, 0).boundingBox();
    const rect = await player(page).boundingBox();
    for (const key of ['x', 'y', 'width', 'height']) {
        expect(Math.abs(rect[key] - anchor[key])).toBeLessThan(1.5);
    }
    await expect(slot.locator('.exe-media-panel__bar')).toHaveCount(0);
    // Only a player error needs the host's localized fallback.
    await player(page).contentFrame().locator('body').evaluate(() => {
        window.parent.postMessage(JSON.stringify({event: 'onError', info: 150}), '*');
    });
    await expect(slot.locator('.exe-media-panel__close')).toHaveText('Cerrar');
    await expect(slot.locator('.exe-media-panel__link')).toHaveAttribute('href', WATCH);
    // No provider script ever runs on the activity page.
    expect(await page.evaluate(() => typeof window.YT + typeof window.Vimeo)).toBe('undefinedundefined');
    expect(asked.every((url) => url.startsWith('https://www.youtube-nocookie.com/embed/'))).toBe(true);

    // A provider this page can show and not drive.
    await box(page, 1).locator('button').click();
    await expect(player(page)).toHaveAttribute('src', 'https://www.dailymotion.com/embed/video/x8abc12');
    await expect(player(page)).toHaveCount(1);

    // Closing it returns the learner to the package.
    await expect(slot.locator('.exe-media-panel__bar')).toHaveCount(0);
    await slot.locator('.exe-media-panel').press('Escape');
    await expect(player(page)).toHaveCount(0);
    await expect(page.locator('#exelearning-media')).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('exelearningobject');
});

test('the site\'s default refuses what is not on its list, and says where else it is', async ({ page }) => {
    const asked = await providers(page);
    await page.goto(ACTIVITY);

    await box(page, 2).locator('button').click();

    // The box says so itself and keeps its link; the page has nothing to show.
    await expect(box(page, 2)).toHaveAttribute('data-exe-embed-facade', 'unavailable');
    await expect(box(page, 2).locator('[role="status"]')).toHaveText(
        'This content cannot be shown here. Open it in a new window.'
    );
    await expect(box(page, 2).locator('a')).toHaveAttribute('href', 'https://example.com/embed');
    await expect(box(page, 2).locator('button')).toHaveCount(0);
    await expect(page.locator('#exelearning-media')).toBeHidden();
    await expect(player(page)).toHaveCount(0);
    expect(asked).toEqual([]);
});

test('an administrator who opened the policy gets any https page shown', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY + '?mode=open');

    await box(page, 2).locator('button').click();

    await expect(player(page)).toHaveAttribute('src', 'https://example.com/embed');
    await expect(player(page)).toHaveAttribute('sandbox', /allow-scripts/);
});

// The stage of view.php in both layouts of styles.css: the panel beside the frame, and above it.
for (const [layout, viewport] of [['wide', { width: 1280, height: 720 }], ['narrow', { width: 700, height: 900 }]]) {
    test(`a video an activity drives plays in the activity's own video area (${layout} page)`, async ({ page }) => {
        await providers(page);
        await page.setViewportSize(viewport);
        await page.goto(ACTIVITY);
        const before = await page.locator('#exelearningobject').boundingBox();

        await content(page).locator('#drive').click();

        await expect(player(page)).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?.*enablejsapi=1/);
        await expect(content(page).locator('#heard')).toHaveText('asked ');
        // Over the frame, where the activity has its video, and not in the panel.
        await expect(page.locator('.exe-media-inline')).toBeVisible();
        await expect(page.locator('#exelearning-media')).toBeHidden();
        expect(await page.locator('#exelearningobject').boundingBox()).toEqual(before);
        await over(page, '#area');

        // The notice of a result that was not saved moves the frame down, and the player with it.
        await page.locator('#exelearning-unsaved').evaluate((notice) => { notice.style.display = ''; });
        await expect.poll(async () => (await page.locator('#exelearningobject').boundingBox()).y).toBeGreaterThan(before.y);
        await over(page, '#area');
    });
}

test('a video with no place in the package plays in the panel, and the activity is told when it is closed', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY);

    await content(page).locator('#drive-beside').click();

    await expect(player(page)).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?.*enablejsapi=1/);
    await expect(content(page).locator('#heard')).toHaveText('asked ');
    await expect(page.locator('#exelearning-media')).toHaveAttribute('data-exe-media-open', 'true');
    await expect(page.locator('#exelearning-media')).toBeVisible();
    await expect(page.locator('.exe-media-inline')).toHaveCount(0);
    await page.locator('.exe-media-panel__close').click();
    await expect(content(page).locator('#heard')).toHaveText('asked closed ');
});

// A game's own fullscreen button asks from inside the package, a document without an origin.
test('a game in the package goes fullscreen by its own button', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY);
    // This page stands in for view.php: its frame carries the permission view.php writes,
    // read from player_iframe::allow_features() so that the two cannot drift.
    const policy = fs.readFileSync(path.join(__dirname, '../../classes/local/ui/player_iframe.php'), 'utf8');
    const allow = /function allow_features\(\): string \{\s*return '([^']*)';/.exec(policy)[1];
    await expect(page.locator('#exelearningobject')).toHaveAttribute('allow', allow);

    await content(page).locator('#full').click();

    await expect(content(page).locator('#screen')).toHaveText('fullscreen');
    expect(await page.evaluate(() => document.fullscreenElement && document.fullscreenElement.id)).toBe('exelearningobject');
});

test('opening the editor stops playback and the same package can play again', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY);
    await box(page, 0).locator('button').click();
    await expect(player(page)).toBeVisible();

    await page.evaluate(() => window.exeMediaHost.closeAll());
    await expect(player(page)).toHaveCount(0);
    await content(page).locator('#drive').click();
    await expect(player(page)).toBeVisible();
    await page.evaluate(() => window.exeMediaHost.closeAll());
    await expect(content(page).locator('#heard')).toHaveText('asked closed ');
    await expect(player(page)).toHaveCount(0);
});

test('with no host on the page the learner keeps the link and is not left waiting', async ({ page }) => {
    const asked = await providers(page);
    await page.clock.install();
    await page.goto(ACTIVITY + '?host=none');
    await expect(box(page, 0).locator('button')).toBeVisible();

    await box(page, 0).locator('button').click();
    await page.clock.fastForward(4000);

    await expect(box(page, 0)).toHaveAttribute('data-exe-embed-facade', 'unavailable');
    await expect(box(page, 0).locator('a')).toHaveAttribute('href', WATCH);
    await expect(player(page)).toHaveCount(0);
    expect(asked).toEqual([]);
});
