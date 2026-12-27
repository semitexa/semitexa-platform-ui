import { expect, type Page, test } from '@playwright/test';

/**
 * A grid with `urlState` takes its view from the address it is opened at. A link may hold anything, so a grid takes
 * only what it has a control for: the rest could be neither seen on the page nor taken back.
 */
const PAGE = '/ui-playground/components/grid';
const CONTRACT = {
    name: 'grid.view.from.the.address',
    modes: ['plain'],
    collection: {
        pagination: { modes: ['page'], defaultPerPage: 25, perPageOptions: [25, 50] },
        filter: { fields: { name: ['contains'] } },
    },
    output: { idField: 'id', fields: [{ name: 'id' }, { name: 'name' }] },
    ui: { filters: { name: { label: 'Name' } } },
};
const ROWS = [{ id: 'p1', name: 'Person 1' }];

/** The page's grid under the name "people", opened at `view`; what it asks its feed for goes to the returned list. */
async function open(page: Page, view: string, collection: object = {}): Promise<string[]> {
    const asked: string[] = [];
    await page.route('**/ui-playground/components/grid/feed**', (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ json: { ...CONTRACT, collection: { ...CONTRACT.collection, ...collection } } });
        asked.push(new URL(route.request().url()).search);

        return route.fulfill({ json: { data: ROWS, meta: { pagination: { mode: 'page', page: 1, perPage: 25, total: 1, pageCount: 1, hasNext: false, hasPrevious: false } } } });
    });
    await page.addInitScript(() => {
        new MutationObserver((_, watch) => {
            const grid = document.querySelector('[data-ui-grid-v2]');
            if (!grid) return;
            watch.disconnect();
            grid.setAttribute('data-ui-grid-url', 'people');
        }).observe(document, { childList: true, subtree: true });
    });
    await page.goto(`${PAGE}?${view}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-ui-grid-url="people"] [data-ui-grid-row-id="p1"]')).toBeAttached({ timeout: 15_000 });

    return asked;
}

const grid = (page: Page) => page.locator('[data-ui-grid-url="people"]');
/** The grid's own part of the address. */
const kept = (page: Page) => page.evaluate(() => Object.fromEntries([...new URLSearchParams(location.search)].filter(([name]) => name.startsWith('people-'))));

test('a grid without a search field takes no search from its address', async ({ page }) => {
    const asked = await open(page, 'people-q=person&people-filter=name:contains:Per');

    expect(asked).toEqual(['?filter=name%3Acontains%3APer&perPage=25']);
    await expect.poll(() => kept(page)).toEqual({ 'people-filter': 'name:contains:Per' });

    // What it did take, "Clear" takes back, and then there is nothing to clear.
    await grid(page).locator('[data-ui-grid-clear]').click();
    await expect.poll(() => asked.at(-1)).toBe('?perPage=25');
    await expect(grid(page).locator('[data-ui-grid-clear]')).toBeHidden();
    await expect.poll(() => kept(page)).toEqual({});
});

test('a grid with a search field shows the search of its address', async ({ page }) => {
    const asked = await open(page, 'people-q=person', { search: { param: 'find' } });

    expect(asked).toEqual(['?find=person&perPage=25']);
    await expect(grid(page).locator('[data-ui-grid-search]')).toHaveValue('person');
    await expect.poll(() => kept(page)).toEqual({ 'people-q': 'person' });
});
