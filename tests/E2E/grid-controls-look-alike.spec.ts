import { expect, type Locator, test } from '@playwright/test';

/**
 * The controls of platform.grid beside each other: a server action of the header is a button as
 * the others are, and the label of a range is as far from its inputs as the labels next to it.
 *
 * The playground's own grid page is opened with the actions given here, and its feed is answered here.
 */
const PAGE = '/ui-playground/components/grid';
const PEOPLE = [{ id: 'p1', email: 'ann@example.test', role: 'owner', createdAt: '2026-11-02T10:00:00+00:00' }];
const CONTRACT = {
    name: 'grid.controls.look.alike',
    modes: ['plain'],
    collection: {
        pagination: { modes: ['page'], defaultPerPage: 25, perPageOptions: [25] },
        sort: { fields: ['email'], default: 'email' },
        search: { param: 'q' },
        filter: { fields: { role: ['contains'], createdAt: ['gte', 'lte'] } },
    },
    output: { idField: 'id', fields: ['id', 'email', 'role', 'createdAt'].map((name) => ({ name })) },
    ui: { filters: { role: { label: 'Role' }, createdAt: { label: 'Created', input: 'date' } } },
};
const ACTIONS = [
    { id: 'import', label: 'Import', scopes: ['header', 'row'] },
    { id: 'purge', label: 'Purge', scopes: ['header', 'row'], tone: 'danger' },
];

/** What makes a button look like one. */
const look = (button: Locator) => button.evaluate((el) => {
    const { borderTopWidth, borderTopStyle, borderTopColor, borderRadius, backgroundColor, color, fontSize, paddingTop, paddingLeft, cursor } = getComputedStyle(el);

    return { borderTopWidth, borderTopStyle, borderTopColor, borderRadius, backgroundColor, color, fontSize, paddingTop, paddingLeft, cursor };
});

test.beforeEach(async ({ page }) => {
    await page.route('**/ui-playground/components/grid/feed**', (route) => route.fulfill({
        json: route.request().method() === 'OPTIONS' ? CONTRACT : {
            data: PEOPLE,
            meta: { pagination: { mode: 'page', page: 1, perPage: 25, total: 1, pageCount: 1, hasNext: false, hasPrevious: false } },
        },
    }));
    await page.addInitScript((actions) => {
        new MutationObserver((_, watch) => {
            const grid = document.querySelector('[data-ui-grid-v2]');
            if (!grid) return;
            watch.disconnect();
            grid.setAttribute('data-ui-grid-server-actions', JSON.stringify(actions));
            grid.setAttribute('data-ui-component-instance-id', 'grid-of-this-test');
        }).observe(document, { childList: true, subtree: true });
    }, ACTIONS);
    await page.goto(PAGE);
    await expect(page.locator('[data-ui-grid-v2] tbody tr')).toHaveCount(1);
});

for (const { id, label } of ACTIONS) {
    test(`${label} above the rows looks as it does in a row`, async ({ page }) => {
        const above = await look(page.locator(`[data-ui-grid-toolbar] [data-ui-grid-server-action="${id}"]`));

        expect(above).toEqual(await look(page.locator(`tbody [data-ui-grid-server-action="${id}"]`)));
        expect(above).toMatchObject({ borderTopStyle: 'solid', borderTopWidth: '1px' });
    });
}

test('the label of a range is as far from its inputs as the one of a filter beside it', async ({ page }) => {
    const gap = async (label: string, input: string) => {
        const [above, below] = [await page.locator(label).boundingBox(), await page.locator(input).boundingBox()];

        return Math.round(below!.y - above!.y - above!.height);
    };
    const filter = await gap('[data-ui-grid-form] label:has([data-ui-grid-filter="role"]) > span', '[data-ui-grid-filter="role"]');

    expect(filter).toBeGreaterThan(0);
    expect(await gap('[data-ui-grid-filter-range="createdAt"] > legend', '[data-ui-grid-range="gte"]')).toBe(filter);
});
