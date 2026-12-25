import { expect, type Locator, type Page, type Route, test } from '@playwright/test';

/**
 * platform.grid in an area it fills (css/zones.css, css/grid.css): the filters stay at the area's
 * top, the pages at its bottom, and only the rows scroll. A window of the OS is such an area.
 *
 * The playground's own grid page is opened with its grid moved into an area, and its feed is
 * answered here: 137 people, by pages, with every kind of filter.
 */
const PAGE = '/ui-playground/components/grid';
const PEOPLE = Array.from({ length: 137 }, (_, i) => ({
    id: `p${i + 1}`,
    email: `person${i + 1}@example.test`,
    name: `Person ${i + 1}`,
    role: i % 2 ? 'owner' : 'editor',
    createdAt: '2026-11-02T10:00:00+00:00',
}));
const CONTRACT = {
    name: 'grid.fills.its.place',
    modes: ['plain'],
    collection: {
        pagination: { modes: ['page'], defaultPerPage: 25, perPageOptions: [25, 50] },
        sort: { fields: ['email'], default: 'email' },
        search: { param: 'q' },
        filter: { fields: { role: ['eq'], name: ['contains'], createdAt: ['gte', 'lte'] } },
    },
    output: { idField: 'id', fields: ['id', 'email', 'name', 'role', 'createdAt'].map((name) => ({ name })) },
    ui: { filters: { role: { label: 'Role' }, name: { label: 'Name' }, createdAt: { label: 'Created', input: 'date' } } },
};
const ROLES = [{ value: '', label: '(any)' }, { value: 'owner', label: 'Owner' }, { value: 'editor', label: 'Editor' }];

/** A frame with a whole page of a live feed. */
const whole = (data: typeof PEOPLE) => ({ _type: 'ui.collection.data', data, meta: { key: 'id', pagination: { mode: 'page', page: 1, perPage: 25, total: PEOPLE.length, pageCount: 6, hasNext: true, hasPrevious: false } } });

type Around = 'area' | 'heading' | 'wrapper with a heading' | 'second grid' | 'second grid in a wrapper' | 'another component' | 'an area in another component' | 'an area in another component, second grid' | 'no area';
type Feed = { rows?: number; by?: 'page' | 'cursor'; fails?: boolean; live?: boolean };

/** The page with its grid as the content of `<div id="around">`, `height` high, answered by `feed`. */
async function open(page: Page, around: Around, height = 560, { rows = PEOPLE.length, by = 'page', fails = false, live = false }: Feed = {}): Promise<Locator> {
    await page.route('**/ui-playground/components/grid/feed**', (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ json: live ? { ...CONTRACT, modes: ['plain', 'sse'] } : CONTRACT });
        if (fails) return route.fulfill({ status: 500, json: {} });
        const asked = new URL(route.request().url()).searchParams;
        const perPage = Number(asked.get('perPage') ?? 25);
        const page = Number(asked.get('page') ?? asked.get('cursor') ?? 1);
        const found = PEOPLE.slice(0, rows).filter((person) => person.email.includes(asked.get('q') ?? ''));
        const pageCount = Math.max(1, Math.ceil(found.length / perPage));
        return route.fulfill({
            json: {
                data: found.slice((page - 1) * perPage, page * perPage),
                meta: {
                    pagination: by === 'cursor'
                        ? { mode: 'cursor', perPage, total: found.length, hasNext: page < pageCount, nextCursor: page < pageCount ? String(page + 1) : null }
                        : { mode: 'page', page, perPage, total: found.length, pageCount, hasNext: page < pageCount, hasPrevious: page > 1 },
                    filterOptions: { role: ROLES },
                },
            },
        });
    });
    // A live feed: the page's stream is in the test's hands, tell() is what the server sends on it.
    if (live) await page.addInitScript((first) => {
        const stream = {
            subscribe: (_feed: object, _view: object, onFrame: (frame: object) => void) => {
                (window as unknown as { tell: object }).tell = onFrame;
                setTimeout(() => onFrame(first));

                return { degraded: false, subscriptionId: 'sse_test', view() {}, unsubscribe() {} };
            },
        };
        (window as unknown as { SemitexaUi: object }).SemitexaUi = Object.defineProperty({}, 'sse', { get: () => stream, set() {} });
    }, whole(PEOPLE.slice(0, 25)));
    await page.addInitScript(({ around, height }) => {
        new MutationObserver((_, watch) => {
            const grid = document.querySelector('[data-ui-grid-v2]');
            if (!grid) return;
            watch.disconnect();
            const area = document.createElement('div');
            area.id = 'around';
            area.setAttribute('sx-padding', '6');
            if (around !== 'no area') area.setAttribute('ui-fill', '');
            area.style.cssText = `position:absolute;inset:0 0 auto;z-index:99999;background:var(--ui-surface-page);--fill-height:${height}px`;
            let inside: Element = around.includes('wrapper') ? area.appendChild(document.createElement('div')) : area;
            if (around.includes('heading')) inside.innerHTML = '<meta name="session"><h1>People</h1><dialog>New person</dialog>';
            if (around.includes('another component')) {
                area.innerHTML = '<section ui-zones><header ui-zone="top">Order 7</header><div ui-zone="middle"></div><footer ui-zone="bottom">Save</footer></section>';
                inside = area.querySelector('[ui-zone="middle"]')!;
            }
            if (around.startsWith('an area in another component')) {
                inside = inside.appendChild(document.createElement('div'));
                inside.setAttribute('ui-fill', '');
                inside.setAttribute('style', '--fill-height:300px');
            }
            inside.appendChild(grid);
            if (around.includes('second grid')) inside.appendChild(grid.cloneNode(true));
            document.body.appendChild(area);
        }).observe(document, { childList: true, subtree: true });
    }, { around, height });
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const area = page.locator('#around');
    await expect(area.locator('[data-ui-grid-v2]').first()).toHaveAttribute('data-ui-grid-v2-state', fails ? 'error' : 'ready', { timeout: 15_000 });
    // Its rows come after 'ready' of a page that has none.
    if (rows > 0 && !fails) await expect(area.locator('[data-ui-grid-row-id]').first()).toBeAttached();

    return area;
}

/** Where the edges are, in whole pixels, and how far things are scrolled. */
const at = (area: Locator) => area.evaluate((el) => {
    const edge = (part: string, side: 'top' | 'bottom') => Math.round(el.querySelector(part)!.getBoundingClientRect()[side]);
    const rows = el.querySelector('[data-ui-grid-scroll]')!;

    return {
        filters: edge('[data-ui-grid-form]', 'top'),
        header: edge('thead th', 'top'),
        rowsEnd: edge('[data-ui-grid-scroll]', 'bottom'),
        pages: edge('[data-ui-grid-foot]', 'top'),
        end: edge('[data-ui-grid-foot]', 'bottom'),
        room: rows.clientHeight,
        firstRow: Math.round(el.querySelector('tbody tr')?.getBoundingClientRect().top ?? 0),
        scrolled: Math.round(rows.scrollTop),
        areaHeight: el.clientHeight,
        areaScrolls: el.scrollHeight > el.clientHeight,
    };
});

const rows = (area: Locator) => area.locator('[data-ui-grid-scroll]');
const scrollRows = (area: Locator, to: number) => rows(area).evaluate((el, top) => { el.scrollTop = top; }, to);
const scrolled = (area: Locator) => rows(area).evaluate((el) => Math.round(el.scrollTop));

/** Scrolls the rows down, asks for another view, and waits until it is drawn. */
async function ask(page: Page, area: Locator, change: () => Promise<unknown>): Promise<void> {
    await scrollRows(area, 240);
    const answered = page.waitForResponse((response) => response.url().includes('/grid/feed') && response.request().method() === 'GET');
    await change();
    await answered;
    await expect(area.locator('[data-ui-grid-v2]')).toHaveAttribute('data-ui-grid-v2-state', 'ready');
}

test.describe('platform.grid fills an area', () => {
    test.use({ viewport: { width: 1100, height: 700 } });

    test('only the rows scroll, between filters at the top and pages at the bottom', async ({ page }) => {
        const area = await open(page, 'area');
        const before = await at(area);
        expect(before).toMatchObject({ filters: 0, end: 560, areaHeight: 560, areaScrolls: false, scrolled: 0 });
        expect(before.rowsEnd).toBe(before.pages);
        expect(before.firstRow).toBeGreaterThan(before.header);
        const filters = area.locator('[data-ui-grid-form]');
        for (const [side, none] of [['border-left-width', '0px'], ['border-top-left-radius', '0px']]) await expect(filters).toHaveCSS(side, none);

        await rows(area).hover();
        await page.mouse.wheel(0, 300);
        await expect.poll(() => scrolled(area)).toBeGreaterThan(200);
        const after = await at(area);
        expect(after).toEqual({ ...before, scrolled: after.scrolled, firstRow: before.firstRow - after.scrolled });
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });

    test('the rows are a stop of the keyboard, and none of them stops under the header', async ({ page }) => {
        const area = await open(page, 'area');
        await expect(rows(area)).toHaveAttribute('role', 'region');
        await expect(rows(area)).toHaveAccessibleName('Rows');

        await rows(area).focus();
        await page.keyboard.press('End');
        await expect.poll(() => rows(area).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
        const under = await area.evaluate((el) => {
            const row = el.querySelector('tbody tr:nth-child(3)')!;
            row.scrollIntoView({ block: 'nearest' });
            return el.querySelector('thead th')!.getBoundingClientRect().bottom - row.getBoundingClientRect().top;
        });
        expect(under).toBeLessThanOrEqual(0);
    });

    test('the pages stay at the bottom with few rows, with none, and with an error instead', async ({ page, context }) => {
        const area = await open(page, 'area', 560, { rows: 2 });
        const few = await at(area);
        expect(few).toMatchObject({ filters: 0, end: 560, areaScrolls: false });
        expect(few.rowsEnd, 'one surface down to the pages').toBe(few.pages);

        await area.locator('[data-ui-grid-search]').fill('nobody');
        await page.keyboard.press('Enter');
        await expect(area.locator('section[data-ui-grid-empty]')).toBeVisible();
        const none = await area.evaluate((el) => ['section[data-ui-grid-empty]', '[data-ui-grid-foot]'].map((part) => {
            const { top, bottom } = el.querySelector(part)!.getBoundingClientRect();
            return [Math.round(top), Math.round(bottom)];
        }));
        expect(none[1][1]).toBe(560);
        expect(none[0][1], 'what is said instead of the rows takes their room').toBe(none[1][0]);

        const broken = await open(await context.newPage(), 'area', 560, { fails: true });
        await expect(broken.locator('[data-ui-grid-error]')).toHaveCSS('border-top-left-radius', '0px');
        const said = await broken.locator('[data-ui-grid-error]').boundingBox();
        expect(said).toMatchObject({ x: 0, y: 0 });
        expect((await at(broken)).filters).toBe(Math.round(said!.height));
        expect((await at(broken)).end).toBe(560);
    });

    test('another page, order, filter or page size is read from its first row; an update stays where it is', async ({ page }) => {
        const area = await open(page, 'area');
        for (const [what, change] of Object.entries({
            'the next page': () => area.locator('[data-ui-grid-next]').click(),
            'a page by its number': () => area.locator('[data-ui-grid-page="3"]').click(),
            'another order': () => area.locator('[data-ui-grid-sort-field="email"]').click(),
            'a choice in a list': () => area.locator('select[data-ui-grid-filter="role"]').selectOption('owner'),
            'a page size': () => area.locator('[data-ui-grid-per-page]').selectOption('50'),
            'a search': async () => { await area.locator('[data-ui-grid-search]').fill('person1'); await page.keyboard.press('Enter'); },
            'nothing filtered': () => area.locator('[data-ui-grid-clear]').click(),
        })) {
            await ask(page, area, change);
            await expect.poll(() => scrolled(area), what).toBe(0);
        }

        const again = () => area.locator('[data-ui-grid-v2]').evaluate((el) => (el as unknown as { __uiGridV2: { pull(): void } }).__uiGridV2.pull());
        await ask(page, area, again);
        expect(await scrolled(area), 'the same view, read again').toBe(240);

        // A slow answer: whoever scrolls the rows still there meanwhile gets the new ones from the first.
        let answer = () => {};
        const slow = async (route: Route) => { await new Promise<void>((resolve) => { answer = resolve; }); await route.fallback(); };
        await page.route('**/grid/feed**', slow);
        const asked = page.waitForRequest('**/grid/feed**');
        await area.locator('[data-ui-grid-sort-field="email"]').click();
        await asked;
        expect(await scrolled(area), 'at once').toBe(0);
        await scrollRows(area, 240);
        answer();
        await expect(area.locator('[data-ui-grid-v2]')).toHaveAttribute('data-ui-grid-v2-state', 'ready');
        expect(await scrolled(area), 'when they are here').toBe(0);
        await page.unroute('**/grid/feed**', slow);

        // One that takes every row away leaves nothing to come back to.
        const empty = (route: Route) => route.fulfill({ json: { data: [], meta: { pagination: { mode: 'page', page: 1, perPage: 25, total: 0, pageCount: 1 } } } });
        await page.route('**/grid/feed**', empty);
        await ask(page, area, again);
        await expect(rows(area)).toBeHidden();
        await page.unroute('**/grid/feed**', empty);
        await again();
        await expect(rows(area)).toBeVisible();
        expect(await scrolled(area), 'rows after none').toBe(0);
    });

    test('what changes meanwhile in the page there was does not pass for the one asked for', async ({ page }) => {
        const area = await open(page, 'area', 560, { live: true });
        const tell = (frame: object) => page.evaluate((said) => (window as unknown as { tell(frame: object): void }).tell(said), frame);
        const [first] = PEOPLE;
        await scrollRows(area, 240);
        await area.locator('[data-ui-grid-sort-field="email"]').click();
        expect(await scrolled(area), 'at once').toBe(0);

        await scrollRows(area, 240);
        await tell({ _type: 'ui.collection.patch', patch: { key: 'id', upsert: [{ ...first, name: 'Renamed' }], remove: [], order: PEOPLE.slice(0, 25).map(({ id }) => id) } });
        await expect(area.locator('[data-ui-grid-row-id="p1"]')).toContainText('Renamed');
        expect(await scrolled(area), 'a row changed').toBe(240);

        await tell(whole(PEOPLE.slice(-25).reverse()));
        await expect(area.locator('[data-ui-grid-row-id]').first()).toHaveAttribute('data-ui-grid-row-id', 'p137');
        expect(await scrolled(area), 'the page asked for').toBe(0);
    });

    test('so is another page of a feed that has no page numbers', async ({ page }) => {
        const area = await open(page, 'area', 560, { by: 'cursor' });
        for (const [button, first] of [['next', 'p26'], ['prev', 'p1']]) {
            await ask(page, area, () => area.locator(`[data-ui-grid-${button}]`).click());
            await expect(area.locator('[data-ui-grid-row-id]').first()).toHaveAttribute('data-ui-grid-row-id', first);
            expect(await scrolled(area), button).toBe(0);
        }
    });

    test('an area as narrow as a phone keeps the search and opens the other filters by a button', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 700 });
        const area = await open(page, 'area', 700);
        const search = area.locator('[data-ui-grid-search]');
        const role = area.locator('[data-ui-grid-filter="role"]');
        const apply = area.locator('[data-ui-grid-form] button[type="submit"]');
        const button = area.locator('[data-ui-grid-filters-toggle]');
        const clear = area.locator('[data-ui-grid-clear]');

        await expect(button).toHaveText('Filters');
        await expect(button).toHaveAttribute('aria-expanded', 'false');
        await expect(search).toBeVisible();
        for (const hidden of [role, apply, clear, area.locator('[data-ui-grid-pages]')]) await expect(hidden).toBeHidden();
        expect(await at(area)).toMatchObject({ filters: 0, end: 700, areaScrolls: false });
        expect((await at(area)).room, 'the rows have most of a phone').toBeGreaterThan(450);

        await button.click();
        await expect(button).toHaveAttribute('aria-expanded', 'true');
        await role.selectOption('owner');
        await expect(button).toHaveText('Filters: 1');
        // Both ends of a range are one filter.
        for (const end of ['gte', 'lte']) await area.locator(`[data-ui-grid-range="${end}"]`).fill('2026-11-02');
        await apply.click();
        await expect(button).toHaveText('Filters: 2');
        await expect(button).toHaveAttribute('aria-expanded', 'false');
        await expect(role).toBeHidden();
        await expect(button, 'the button pressed is gone, the keyboard goes on from here').toBeFocused();

        await button.click();
        await search.fill('person1');
        await page.keyboard.press('Enter');
        await expect(role).toBeHidden();
        await expect(search).toBeFocused();

        // What is on can be taken off without opening them, from a button in the same row.
        const [box, beside] = [(await clear.boundingBox())!, (await button.boundingBox())!];
        expect(Math.round(box.y)).toBe(Math.round(beside.y));
        await clear.click();
        await expect(button).toHaveText('Filters');
        await expect(search).toHaveValue('');
        await expect(clear).toBeHidden();
    });

    for (const width of [320, 390]) {
        test(`on a phone ${width} wide nothing is cut off, and the dates of a range have a row of their own`, async ({ page }) => {
            await page.setViewportSize({ width, height: 700 });
            const area = await open(page, 'area', 700);
            const box = async (part: string) => (await area.locator(part).boundingBox())!;
            const fits = async () => {
                for (const part of ['[data-ui-grid-form]', '[data-ui-grid-foot]']) {
                    expect(await area.locator(part).evaluate((el) => el.scrollWidth - el.clientWidth), part).toBeLessThanOrEqual(0);
                }
            };
            const [button, search] = [await box('[data-ui-grid-filters-toggle]'), await box('[data-ui-grid-search]')];
            expect(button.y, 'the button is beside the search').toBeLessThan(search.y + search.height);
            await fits();

            await area.locator('[data-ui-grid-filters-toggle]').click();
            await fits();
            // One filter fewer: the range is next to one there is room beside.
            await area.locator('label:has([data-ui-grid-filter="name"])').evaluate((el) => el.remove());
            await fits();
            const [role, from, to] = [await box('[data-ui-grid-filter="role"]'), await box('[data-ui-grid-range="gte"]'), await box('[data-ui-grid-range="lte"]')];
            expect([from.x, to.x + to.width].map(Math.round), 'as wide as another filter in a row of its own').toEqual([role.x, role.x + role.width].map(Math.round));
            expect([from.y, Math.round(from.width)]).toEqual([to.y, Math.round(to.width)]);
        });
    }

    for (const around of ['heading', 'wrapper with a heading'] as const) {
        test(`a heading stays above the filters, and a dialog in the middle of the screen: ${around}`, async ({ page }) => {
            const area = await open(page, around);
            const heading = (await area.locator('h1').boundingBox())!;
            const parts = await at(area);

            expect(heading.y).toBeGreaterThan(8);
            expect(heading.x).toBeGreaterThan(8);
            expect(parts.filters).toBeGreaterThanOrEqual(Math.floor(heading.y + heading.height));
            expect(parts).toMatchObject({ end: 560, areaScrolls: false });
            expect(parts.room).toBeGreaterThan(190);

            const dialog = area.locator('dialog');
            for (const place of ['first', 'between', 'last'] as const) {
                await dialog.evaluate((el: HTMLDialogElement, place) => {
                    const grid = el.parentElement!.querySelector('[data-ui-grid-v2]')!;
                    el.close();
                    if (place === 'between') grid.before(el);
                    else grid.parentElement![place === 'first' ? 'prepend' : 'append'](el);
                    el.showModal();
                }, place);
                const { x, y, width, height } = (await dialog.boundingBox())!;
                expect(Math.abs(x * 2 + width - 1100), place).toBeLessThan(2);
                expect(Math.abs(y * 2 + height - 700), place).toBeLessThan(2);
                expect((await area.locator('h1').boundingBox())!.y, `under a dialog that is ${place}`).toBeGreaterThan(8);
            }

            // What is said under it keeps off the edges as well, also before a dialog or a script.
            await area.locator('[data-ui-grid-v2]').evaluate((grid) => {
                grid.after(Object.assign(document.createElement('p'), { id: 'note', textContent: 'Kept for a year.' }), document.querySelector('#around dialog')!, document.createElement('script'));
            });
            const note = (await area.locator('#note').boundingBox())!;
            expect(note.x).toBeGreaterThan(8);
            expect(note.y).toBeGreaterThanOrEqual((await at(area)).end);
            expect(note.y + note.height).toBeLessThan(560 - 8);

            await expect(area.locator('thead th').first()).toHaveCSS('position', 'sticky');
            await page.setViewportSize({ width: 390, height: 700 });
            await expect(area.locator('[data-ui-grid-filters-toggle]')).toBeVisible();
        });
    }

    test('of two grids of which one is hidden the other fills the area: tabs', async ({ page }) => {
        const area = await open(page, 'second grid');
        const [first, second] = [area.locator('[data-ui-grid-v2]').first(), area.locator('[data-ui-grid-v2]').last()];
        const edges = async (grid: Locator) => {
            const { y, height } = (await grid.boundingBox())!;

            return [y, y + height].map(Math.round);
        };

        // Its rows are a stop of the keyboard with a name while it fills the area, and only then.
        const stop = async (grid: Locator, name: string | null) => {
            for (const [attribute, value] of [['tabindex', '0'], ['role', 'region'], ['aria-label', 'Rows']]) {
                const its = () => rows(grid).getAttribute(attribute);
                await expect.poll(its, attribute).toBe(name === null ? null : value);
            }
        };

        for (const grid of [first, second]) await stop(grid, null);
        await first.evaluate((el) => { el.hidden = true; });
        expect(await edges(second)).toEqual([0, 560]);
        await stop(second, 'Rows');
        await first.evaluate((el) => { el.hidden = false; });
        await stop(second, null);
        await second.evaluate((el) => { el.hidden = true; });
        expect(await edges(first)).toEqual([0, 560]);
        await stop(first, 'Rows');
    });

    test('an area too low for its bars and a few rows scrolls whole', async ({ page }) => {
        const area = await open(page, 'area', 240);
        const low = await at(area);

        expect(low).toMatchObject({ filters: 0, areaHeight: 240, areaScrolls: true });
        expect(low.room).toBeGreaterThan(180);
        expect(low.end).toBeGreaterThan(240);
        await area.locator('[data-ui-grid-form]').hover();
        await page.mouse.wheel(0, 400);
        await expect.poll(async () => (await at(area)).end, 'down to its bottom').toBe(240);
    });

    test('what is no grid fills it the same way, by the zones it names', async ({ page }) => {
        const area = await open(page, 'another component', 400);
        const zones = () => area.evaluate((el) => ['top', 'middle', 'bottom'].map((zone) => {
            const part = el.querySelector(`:scope > section > [ui-zone="${zone}"]`)!;
            const { top, bottom } = part.getBoundingClientRect();
            part.scrollTop = 50;
            return [Math.round(top), Math.round(bottom), Math.round(part.scrollTop)];
        }));
        const [top, middle, bottom] = await zones();
        expect([top[0], bottom[1]]).toEqual([0, 400]);
        expect([middle[0], middle[1]]).toEqual([top[1], bottom[0]]);
        expect([top[2], middle[2], bottom[2]], 'the middle alone scrolls').toEqual([0, 50, 0]);

        // Too low an area scrolls down to the bottom, also of a component that cuts off what does not fit in it.
        await area.evaluate((el: HTMLElement) => {
            el.style.setProperty('--fill-height', '120px');
            (el.firstElementChild as HTMLElement).style.overflow = 'hidden';
            el.scrollTop = el.scrollHeight;
        });
        expect((await zones())[2][1]).toBe(120);
    });

    test('a grid in a zone of another component is a part of it, and looks as on any page', async ({ page, context }) => {
        const look = async (tab: Page, around: Around) => {
            await tab.setViewportSize({ width: 390, height: 700 });

            return (await open(tab, around, 400)).evaluate((el) => {
                const style = (part: string) => getComputedStyle(el.querySelector(part)!);
                const width = (part: string) => Math.round(el.querySelector(part)!.getBoundingClientRect().width);
                const rows = el.querySelector('[data-ui-grid-scroll]')!;

                return {
                    header: style('thead th').position,
                    frame: [style('[data-ui-grid-scroll]').borderTopWidth, style('[data-ui-grid-form]').borderTopLeftRadius],
                    asWideAsTheGrid: width('[data-ui-grid-scroll]') === width('[data-ui-grid-v2]'),
                    hiddenRows: rows.scrollHeight - rows.clientHeight,
                    region: rows.getAttribute('role'),
                    filtersButton: style('[data-ui-grid-filters-toggle]').display,
                    aFilter: el.querySelector('[data-ui-grid-filter="role"]')!.checkVisibility(),
                    pages: style('[data-ui-grid-pages]').display,
                };
            });
        };
        const inside = await look(page, 'another component');

        expect(inside).toMatchObject({ header: 'static', asWideAsTheGrid: true, hiddenRows: 0, region: null, filtersButton: 'none' });
        expect(inside).toEqual(await look(await context.newPage(), 'no area'));
        // Nor is one of two in an area there.
        expect(await look(await context.newPage(), 'an area in another component, second grid')).toEqual(inside);
        // An area made for it there it fills like any other.
        expect(await look(await context.newPage(), 'an area in another component')).toMatchObject({
            header: 'sticky', frame: ['0px', '0px'], region: 'region', filtersButton: 'flex', aFilter: false, pages: 'none',
        });
    });

    for (const around of ['no area', 'second grid', 'second grid in a wrapper'] as const) {
        test(`as a part of a page the grid scrolls with it: ${around}`, async ({ page }) => {
            const area = await open(page, around);
            const parts = await at(area);

            expect(parts.filters).toBeGreaterThan(8);
            expect(parts.areaScrolls).toBe(false);
            expect(parts.areaHeight).toBeGreaterThan(900);
            expect(await rows(area).first().evaluate((el) => [el.scrollHeight - el.clientHeight, el.getAttribute('role'), el.getAttribute('tabindex')])).toEqual([0, null, null]);
            await page.setViewportSize({ width: 390, height: 700 });
            await expect(area.locator('[data-ui-grid-filters-toggle]').first()).toBeHidden();
            await expect(area.locator('[data-ui-grid-filter="role"]').first(), 'nor does a phone hide its filters').toBeVisible();
        });
    }

    test('printed, every row of the page is there', async ({ page }) => {
        const area = await open(page, 'area');
        await page.emulateMedia({ media: 'print' });
        const printed = await at(area);

        expect(printed.areaHeight).toBeGreaterThan(900);
        expect(printed.room).toBeGreaterThan(900);
        expect(printed.areaScrolls).toBe(false);
    });
});
