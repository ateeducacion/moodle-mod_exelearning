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
const player = (page) => page.locator('#exelearning-media iframe');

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

test('the site\'s default shows its listed providers beside the package, sandboxed', async ({ page }) => {
    const asked = await providers(page);
    await page.goto(ACTIVITY);

    await box(page, 0).locator('button').click();

    // The address is this page's own doing: the privacy host, the id, and the author's start time.
    await expect(player(page)).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?/);
    await expect(player(page)).toHaveAttribute('src', /[?&]start=12(&|$)/);
    const sandbox = await player(page).getAttribute('sandbox');
    expect(sandbox).toContain('allow-same-origin');
    expect(sandbox).not.toMatch(/allow-top-navigation|allow-modals/);
    await expect(page.locator('#exelearning-media')).toHaveAttribute('data-exe-media-open', 'true');
    await expect(page.locator('#exelearning-media')).toBeVisible();
    // The strings view.php passes are used, and the link out is on this page.
    await expect(page.locator('.exe-media-panel__close')).toHaveText('Cerrar');
    await expect(page.locator('.exe-media-panel__link')).toHaveAttribute('href', WATCH);
    // No provider script ever runs on the activity page.
    expect(await page.evaluate(() => typeof window.YT + typeof window.Vimeo)).toBe('undefinedundefined');
    expect(asked.every((url) => url.startsWith('https://www.youtube-nocookie.com/embed/'))).toBe(true);

    // A provider this page can show and not drive.
    await box(page, 1).locator('button').click();
    await expect(player(page)).toHaveAttribute('src', 'https://www.dailymotion.com/embed/video/x8abc12');
    await expect(player(page)).toHaveCount(1);

    // Closing it returns the learner to the package.
    await page.locator('.exe-media-panel__close').click();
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

test('an activity in the package can ask for a video and is told when it is closed', async ({ page }) => {
    await providers(page);
    await page.goto(ACTIVITY);

    await content(page).locator('#drive').click();

    await expect(player(page)).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/aqz-KE-bpKQ\?.*enablejsapi=1/);
    await expect(content(page).locator('#heard')).toHaveText('asked ');
    await page.locator('.exe-media-panel__close').click();
    await expect(content(page).locator('#heard')).toHaveText('asked closed ');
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
