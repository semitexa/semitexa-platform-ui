import { expect, type Page, test } from '@playwright/test';

/**
 * tk-shell-menu-button-vanishes-on-a-phone: a top bar short of room took it from the menu button, down to nothing, so the
 * navigation could not be opened; and the search box lay over the name and over the controls at the end.
 */
const PAGE = '/playground';

/** What stands in the top bar, from left to right: the edges of each, and the width of the shell. */
const topBar = (page: Page) => page.evaluate(() => {
    const edges = (at: string) => {
        const box = document.querySelector(`[ui-app-topbar] ${at}`)!.getBoundingClientRect();

        return { at, left: Math.round(box.left), right: Math.round(box.right), width: Math.round(box.width) };
    };

    return { parts: ['[ui-app-menu]', '[ui-app-brand]', '[ui-command-trigger]', '[ui-app-topbar-end]'].map(edges), page: innerWidth };
});

for (const width of [320, 390, 639, 640, 700, 895]) {
    test(`at ${width} px the top bar has everything beside each other, and the menu opens`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await page.goto(PAGE, { waitUntil: 'load' });

        const { parts, page: right } = await topBar(page);
        expect(parts[0].width).toBe(36);
        expect(parts[1].width, 'something of the name').toBeGreaterThan(width < 390 ? 0 : 40);
        expect(parts[2].width).toBeGreaterThanOrEqual(36);
        for (let i = 1; i < parts.length; i++) {
            expect(parts[i].left, `${parts[i].at} begins after ${parts[i - 1].at}`).toBeGreaterThanOrEqual(parts[i - 1].right);
        }
        expect(parts[3].right).toBeLessThanOrEqual(right);

        await page.getByRole('button', { name: 'Open navigation' }).click();
        await expect(page.locator('nav[ui-app-sidebar]')).toBeVisible();
    });
}

test('controls for which there is no room at all do not take it from the menu button', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(PAGE, { waitUntil: 'load' });
    const end = async () => (await topBar(page)).parts[3].width;
    const before = await end();
    await page.locator('[ui-app-topbar-end]').evaluate((el) => {
        const more = document.createElement('span');
        more.style.cssText = 'flex: none; inline-size: 200px';
        el.append(more);
    });

    expect((await topBar(page)).parts[0].width).toBe(36);
    expect(await end(), 'each of them has its own width').toBeGreaterThanOrEqual(before + 200);
});

test('on a phone the search box is an icon with its name, and opens the search', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto(PAGE, { waitUntil: 'load' });

    await page.getByRole('button', { name: /Search/ }).click();
    await expect(page.getByRole('combobox', { name: /Search/ })).toBeVisible();
});

test('a wide shell has the search box in the middle, as wide as it was', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await page.goto(PAGE, { waitUntil: 'load' });

    expect((await topBar(page)).parts[2].width).toBe(224);
    await expect(page.locator('[ui-command-trigger] > span')).toBeVisible();
});
