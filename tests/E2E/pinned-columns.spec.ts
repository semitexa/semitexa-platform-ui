import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * Pinned columns (css/pinned-columns.css, js/pinned-columns.js): in a platform.grid and a platform.table
 * wider than their place the first column and the actions stay, and the rest scrolls between them.
 *
 * The grid is the playground's own page with its feed answered here: thirty people, eleven columns. The
 * table is the one of the UI Workbench.
 */
const FIELDS = ['id', 'name', 'company', 'email', 'phone', 'city', 'plan', 'seats', 'renewsAt', 'total', 'note'];
const FORMATS: Record<string, string> = { id: 'mono', plan: 'badge', seats: 'number', total: 'number', renewsAt: 'datetime' };
const PEOPLE = Array.from({ length: 30 }, (_, i) => ({
    id: `row-${i + 1}`, name: i % 7 === 3 ? `Oleksandra Bondarenko-Kovalchuk ${i + 1}` : `Person Number ${i + 1}`, company: `Northern Lights ${i + 1}`,
    email: `person${i + 1}@example.test`, phone: `+1 202 555 01${10 + i}`, city: 'Singapore', plan: 'business', seats: 3 + i, renewsAt: '2027-03-12T10:00:00+00:00', total: 120 * i, note: 'A-rather-long-unbroken-note',
}));
const META = { pagination: { mode: 'page', page: 1, perPage: 30, total: 30, pageCount: 1, hasNext: false, hasPrevious: false } };

type Grid = { width?: number; pins?: Record<string, string>; formats?: Record<string, string>; fields?: string[]; select?: boolean; actions?: boolean; fill?: boolean; dir?: 'rtl'; mode?: 'light' | 'dark'; open?: string; motion?: boolean };

/** The grid in a place `width` wide, and the box of it that scrolls. */
async function grid(page: Page, { width = 820, pins = {}, formats = {}, fields = FIELDS, select = true, actions = true, fill = false, dir, mode = 'light', open = 'Open', motion = false }: Grid = {}): Promise<Locator> {
    await page.emulateMedia({ colorScheme: mode, reducedMotion: motion ? 'no-preference' : 'reduce' });
    const contract = {
        name: 'pinned.columns', modes: ['plain', 'sse'],
        collection: { pagination: { modes: ['page'], defaultPerPage: 30 }, sort: { fields: ['name'], default: 'name' } },
        output: { idField: 'id', fields: FIELDS.map((name) => ({ name })) },
        ui: { columns: fields.map((field) => ({ field, label: field, format: formats[field] ?? FORMATS[field] ?? 'text', ...(pins[field] ? { pin: pins[field] } : {}) })) },
    };
    await page.route('**/ui-playground/components/grid/feed**', (route) => route.fulfill({ json: route.request().method() === 'OPTIONS' ? contract : { data: PEOPLE, meta: META } }));
    await page.addInitScript((wanted) => {
        // A test that opens several grids leaves a script of each: the last one says which it is now.
        const here = window as unknown as { wanted?: typeof wanted };
        const again = here.wanted !== undefined;
        here.wanted = wanted;
        if (again) return;
        // The page's stream is in the test's hands: tell() is what the server sends on it.
        const stream = { subscribe: (_feed: object, _view: object, onFrame: (frame: object) => void) => { (window as unknown as { tell: object }).tell = onFrame; setTimeout(() => onFrame(here.wanted!.first)); return { degraded: false, subscriptionId: 'sse_test', view() {}, unsubscribe() {} }; } };
        (window as unknown as { SemitexaUi: object }).SemitexaUi = Object.defineProperty({}, 'sse', { get: () => stream, set() {} });
        new MutationObserver((_, watch) => {
            const own = document.querySelector('[data-ui-grid-v2]');
            if (!own) return;
            watch.disconnect();
            const { width, select, actions, fill, dir, open } = here.wanted!;
            if (dir) document.documentElement.dir = dir;
            own.setAttribute('data-ui-component-instance-id', 'uci_demo_000000001');
            own.setAttribute('data-ui-grid-server-actions', JSON.stringify([...(select ? [{ id: 'archive', label: 'Archive', scopes: ['bulk'] }] : []), ...(actions ? [{ id: 'pay', label: 'Pay', scopes: ['row'] }] : [])]));
            own.setAttribute('data-ui-grid-row-actions', JSON.stringify(actions ? [{ label: open, href: '/x/{id}' }] : []));
            const place = document.createElement('div');
            place.id = 'around';
            if (fill) place.setAttribute('ui-fill', '');
            place.style.cssText = `position:absolute;top:0;left:0;width:${width}px;z-index:99999;background:var(--ui-surface-page);--fill-height:500px`;
            place.appendChild(own);
            document.body.appendChild(place);
        }).observe(document, { childList: true, subtree: true });
    }, { width, select, actions, fill, dir, open, first: { _type: 'ui.collection.data', data: PEOPLE, meta: { key: 'id', ...META } } });
    await page.goto('/ui-playground/components/grid', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#around [data-ui-grid-row-id="row-30"]')).toBeAttached({ timeout: 15_000 });
    await page.evaluate(() => document.fonts.ready);

    const box = page.locator('#around [data-ui-grid-scroll]');
    await settled(box);

    return box;
}

/** The script had its say of the table: it fits, or its columns are held. */
const settled = (box: Locator) => expect.poll(() => box.evaluate((el) => !el.hasAttribute('ui-pins') || el.hasAttribute('ui-scrolls') || el.scrollWidth - el.clientWidth <= 1)).toBe(true);

/** The wide table of the Workbench, as it is there or in a place `width` wide. */
async function table(page: Page, mode: 'light' | 'dark' = 'light', example = 'wide', width = 0): Promise<Locator> {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const answer = await page.goto(`/__ui/workbench?entry=platform.table&mode=${mode}&skin=default`, { waitUntil: 'load' });
    test.skip(answer?.status() === 404, 'UI Workbench is closed here (needs APP_ENV=dev or PLATFORM_UI_WORKBENCH=1)');
    const box = page.locator(`[data-workbench-example="${example}"] [ui-table="scroll"]`);
    if (width > 0) await box.evaluate((el, px) => { (el.closest('[ui-component="table"]') as HTMLElement).style.width = `${px}px`; }, width);
    await box.scrollIntoViewIfNeeded();
    await settled(box);

    return box;
}

/** What the server sends on the stream of the grid: these rows are on the page now. */
const tell = (page: Page, rows: object[]) => page.evaluate((frame) => (window as unknown as { tell: (frame: object) => void }).tell(frame), { _type: 'ui.collection.data', data: rows, meta: { key: 'id', ...META } });

const scrollTo = async (box: Locator, left: number) => {
    await box.evaluate((el, to) => { el.scrollLeft = to; }, left);
    await box.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))));
};
const furthest = (box: Locator) => box.evaluate((el) => el.scrollWidth - el.clientWidth);

/** Where the cells of the nth row are, from the start edge of the box: {pin or column number: [from, to]}. */
const places = (box: Locator, row = 'tbody tr:nth-child(2)') => box.evaluate((el, row) => {
    const outer = el.getBoundingClientRect();
    const rtl = getComputedStyle(el).direction === 'rtl';
    const edge = rtl ? outer.right - el.clientLeft : outer.left + el.clientLeft;

    return Object.fromEntries([...(el.querySelector(row) as HTMLTableRowElement).cells].map((cell, i) => {
        const at = cell.getBoundingClientRect();
        return [cell.getAttribute('ui-pin') ?? String(i), (rtl ? [edge - at.right, edge - at.left] : [at.left - edge, at.right - edge]).map(Math.round)];
    })) as Record<string, number[]>;
}, row);

/** Which pinned columns show a line at their edge. One with the next pinned column over its line does not. */
const lines = (box: Locator) => box.evaluate((el) => [...el.querySelectorAll('thead [ui-pin]')].filter((cell) => {
    const line = getComputedStyle(cell, '::before');
    const at = cell.getBoundingClientRect();
    const right = cell.getAttribute('ui-pin')!.startsWith('start') === (getComputedStyle(el).direction === 'ltr');
    const beside = document.elementFromPoint(right ? at.right + 2 : at.left - 2, at.top + at.height / 2);

    return line.content !== 'none' && Number(line.opacity) > 0 && !beside?.closest('[ui-pin]');
}).map((cell) => cell.getAttribute('ui-pin')));

/** The colours the screen shows at points of it, as "r,g,b". */
async function colours(page: Page, points: { x: number; y: number }[], animations: 'allow' | 'disabled' = 'disabled'): Promise<string[]> {
    const shot = (await page.screenshot({ animations })).toString('base64');

    return page.evaluate(async ({ shot, points }) => {
        const picture = new Image();
        picture.src = `data:image/png;base64,${shot}`;
        await picture.decode();
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [picture.width, picture.height];
        const pen = canvas.getContext('2d')!;
        pen.drawImage(picture, 0, 0);

        return points.map(({ x, y }) => [...pen.getImageData(Math.round(x), Math.round(y), 1, 1).data].slice(0, 3).join());
    }, { shot, points });
}

/** How far apart colours are in the channel they differ most in. Layers of see-through ones come out a step or two apart. */
const apart = (seen: string[]) => Math.max(...[0, 1, 2].map((channel) => {
    const values = seen.map((colour) => Number(colour.split(',')[channel]));
    return Math.max(...values) - Math.min(...values);
}));

/** An empty place of every cell in sight of a row, near its top: the pinned ones and the others. */
const emptyPlaces = (box: Locator, row: string) => box.evaluate((el, row) => {
    const tr = el.querySelector(row) as HTMLTableRowElement;
    const outer = el.getBoundingClientRect();
    const taken = [...tr.cells].filter((cell) => getComputedStyle(cell).position === 'sticky' && cell.hasAttribute('ui-pin')).map((cell) => cell.getBoundingClientRect());

    return [...tr.cells].flatMap((cell) => {
        const at = cell.getBoundingClientRect();
        // Past the shade of a line, and clear of the text, which begins after the padding.
        const spot = { x: at.left + at.width - 10, y: at.top + 4, pinned: cell.hasAttribute('ui-pin') };
        const covered = !spot.pinned && taken.some((pin) => spot.x > pin.left - 12 && spot.x < pin.right + 12);
        return covered || spot.x < outer.left || spot.x > outer.right ? [] : [spot];
    });
}, row);

test.describe('platform-ui · pinned columns', () => {
    test('the checkboxes, the name and the actions of a grid stay while the rest scrolls', async ({ page }) => {
        const box = await grid(page);
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
        const room = await box.evaluate((el) => el.clientWidth);
        const { 'start-1': select, '1': id, 'start-2': name } = await places(box);
        expect([select[0], id[0], name[0]], 'not scrolled, each is where it was').toEqual([0, select[1], id[1]]);
        for (const left of [0, 100, 300, await furthest(box)]) {
            await scrollTo(box, left);
            // The id, which is only an id, goes away between the checkboxes and the name.
            const from = Math.max(select[1], id[1] - left);
            for (const row of ['thead tr', 'tbody tr:nth-child(2)', 'tbody tr:nth-child(4)']) {
                const at = await places(box, row);
                expect(at['start-1'], `${row} at ${left}`).toEqual(select);
                expect(at['start-2'], `${row} at ${left}`).toEqual([from, from + name[1] - name[0]]);
                expect(at['end-1'][1], `${row} at ${left}`).toBe(room);
            }
        }
        // The actions stand as far from each other as in a grid that fits.
        const gap = (of: Locator) => of.evaluate((el) => { const [one, next] = [...el.querySelectorAll('tbody tr:nth-child(2) [data-ui-grid-row-action]')].map((action) => action.getBoundingClientRect()); return Math.round((next.left - one.right) * 10) / 10; });
        const pinned = await gap(box);
        expect(pinned).toBeGreaterThan(2);
        await page.unrouteAll();
        expect(await gap(await grid(page, { width: 2200 }))).toBe(pinned);
    });

    test('what stays is the first column that tells rows apart, and what a column says itself', async ({ page }) => {
        const held = async (wanted: Grid) => {
            const box = await grid(page, { ...wanted, width: 700 });
            const named = await box.evaluate((el) => [...el.querySelectorAll('thead th')].filter((th) => th.hasAttribute('ui-pin')).map((th) => `${th.textContent!.replace(/\W/g, '') || 'select'} ${th.getAttribute('ui-pin')}`));
            await expect(box).toHaveAttribute('ui-scrolls', /./);
            await page.unrouteAll();
            return named;
        };
        const without = { select: false, actions: false };
        expect(await held(without), 'no actions: the last one is not pinned').toEqual(['name start-1']);
        expect(await held({ ...without, fields: FIELDS.slice(1) })).toEqual(['name start-1']);
        expect(await held({ pins: { id: 'start', name: 'none', total: 'end', city: 'start' } })).toEqual(['select start-1', 'id start-2', 'city start-3', 'total end-2', 'Actions end-1']);
        expect(await held({ actions: false, pins: { name: 'none', note: 'end' } }), 'the checkboxes do not stay alone').toEqual(['note end-1']);
    });

    test('from right to left the sides are the other ones', async ({ page }) => {
        const box = await grid(page, { dir: 'rtl' });
        expect((await places(box))['start-1'][0]).toBe(0);
        await scrollTo(box, -100);
        const start = await places(box);
        expect(start['start-2'][0]).toBe(start['start-1'][1]);
        await scrollTo(box, -300);
        const at = await places(box);
        expect([at['start-1'], at['start-2'], at['end-1']]).toEqual([start['start-1'], start['start-2'], start['end-1']]);
        expect(at['end-1'][1]).toBe(await box.evaluate((el) => el.clientWidth));
        expect(at['3'][0]).toBe(start['3'][0] - 200);
        await expect.poll(() => lines(box)).toEqual(['start-2', 'end-1']);
        await scrollTo(box, 0);
        await expect.poll(() => lines(box)).toEqual(['end-1']);
    });

    test('in a narrow place only the first column stays, and takes no more than half of it', async ({ page }) => {
        const box = await grid(page, { width: 390 });
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2');
        await scrollTo(box, 400);
        const at = await places(box, 'tbody tr:nth-child(4)');
        const room = await box.evaluate((el) => el.clientWidth);
        expect(at['start-1'][0]).toBe(0);
        expect(at['start-2'][0]).toBe(at['start-1'][1]);
        expect(at['start-2'][1]).toBeLessThanOrEqual(room / 2 + 1);
        expect(at['end-1'][0], 'the actions scroll away').toBeGreaterThan(room);

        // A long word too: the column is as wide as it may be, and the word goes on in the next line.
        await box.evaluate((el) => { el.querySelector('tbody tr:nth-child(2) [ui-pin="start-2"] [ui-pin-box]')!.textContent = 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbauunterbeamtengesellschaft'; });
        await expect.poll(async () => (await places(box))['start-2'][1]).toBeLessThanOrEqual(room / 2 + 1);
        expect(await box.evaluate((el) => { const holds = el.querySelector('tbody tr:nth-child(2) [ui-pin="start-2"] [ui-pin-box]')!; return holds.scrollWidth <= holds.clientWidth; })).toBe(true);
    });

    test('a line at the edge only while something is scrolled under it', async ({ page }) => {
        const box = await grid(page, { pins: { email: 'start' }, width: 1000 });
        await expect.poll(() => lines(box)).toEqual(['end-1']);
        await scrollTo(box, 20);
        await expect.poll(() => lines(box), 'the id goes under the checkboxes').toEqual(['start-1', 'end-1']);
        await scrollTo(box, 100);
        await expect.poll(() => lines(box), 'the company goes under the name').toEqual(['start-2', 'end-1']);
        await scrollTo(box, await furthest(box));
        await expect.poll(() => lines(box), 'the email came to the name, and nothing is under the actions').toEqual(['start-3']);
        await scrollTo(box, 0);
        await expect.poll(() => lines(box)).toEqual(['end-1']);
    });

    for (const mode of ['light', 'dark'] as const) {
        test(`a pinned cell has the colour of its row, and nothing shows through it (${mode})`, async ({ page }) => {
            const same = async (box: Locator, row: string, what: string) => {
                const spots = await emptyPlaces(box, row);
                expect(spots.filter((spot) => spot.pinned).length, what).toBe(3);
                expect(spots.filter((spot) => !spot.pinned).length, what).toBeGreaterThan(0);
                const seen = await colours(page, spots);
                expect(apart(seen), `${what}: ${seen.join(' ')}`).toBeLessThanOrEqual(2);

                return seen[0];
            };
            const box = await table(page, mode);
            await scrollTo(box, 330);
            const plain = await same(box, 'tbody tr:nth-child(1)', 'a row');
            const striped = await same(box, 'tbody tr:nth-child(2)', 'a stripe');
            expect(apart([striped, plain])).toBeGreaterThan(2);
            await same(box, 'thead tr', 'the header');
            await box.locator('tbody tr:nth-child(3) td:nth-child(2)').hover();
            expect(apart([await same(box, 'tbody tr:nth-child(3)', 'a row under the pointer'), plain])).toBeGreaterThan(2);
            // A colour somebody gives a row, as a page does for a selected one: see-through, on a stripe.
            await box.locator('tbody tr:nth-child(4)').evaluate((tr) => { tr.style.background = 'rgb(200 30 90 / 0.25)'; });
            expect(apart([await same(box, 'tbody tr:nth-child(4)', 'a row with a colour of its own'), striped])).toBeGreaterThan(2);
            // Another theme on the open page, and a table with no surface of its own on a see-through one.
            await page.addStyleTag({ content: `*, ::before, ::after { transition: none !important; }
                [data-workbench-stage] { background: rgb(180 120 20) !important; } [ui-component="table"] { background: rgb(20 90 200 / 0.3) !important; }` });
            await page.evaluate((to) => document.documentElement.setAttribute('data-skin-mode', to), mode === 'light' ? 'dark' : 'light');
            await expect.poll(async () => apart(await colours(page, await emptyPlaces(box, 'tbody tr:nth-child(1)'))), 'another theme').toBeLessThanOrEqual(2);
            await same(box, 'tbody tr:nth-child(2)', 'a stripe on a see-through surface');
            await box.evaluate((el) => { (el.closest('[data-workbench-stage]') as HTMLElement).style.setProperty('background', 'rgb(40 150 60)', 'important'); });
            await expect.poll(async () => apart(await colours(page, await emptyPlaces(box, 'tbody tr:nth-child(1)'))), 'another colour around the table').toBeLessThanOrEqual(2);
            await box.evaluate((el) => { (el.querySelector('table') as HTMLElement).style.background = 'rgb(120 60 160 / 0.5)'; });
            await expect.poll(async () => apart(await colours(page, await emptyPlaces(box, 'tbody tr:nth-child(1)'))), 'another colour of the table').toBeLessThanOrEqual(2);
            // A colour given to the cells and not to the row: what is scrolled under does not show through it.
            await page.addStyleTag({ content: '[ui-component="table"] tbody tr:nth-child(3) > td { background: rgb(200 30 90 / 0.25); color: transparent !important; }' });
            await page.addStyleTag({ content: '[ui-component="table"] tbody tr:nth-child(3) > td:not([ui-pin]) { background: #000; }' });
            const over = (await emptyPlaces(box, 'tbody tr:nth-child(3)')).filter((spot) => spot.pinned);
            const bare = (await emptyPlaces(box, 'tbody tr:nth-child(1)')).filter((spot) => !spot.pinned)[0];
            const [under, ...cells] = await colours(page, [bare, ...over]);
            const tinted = under.split(',').map((value, i) => Math.round(Number(value) * 0.75 + [200, 30, 90][i] * 0.25)).join();
            expect(apart([tinted, ...cells]), `a colour of the cells: ${tinted} ${cells.join(' ')}`).toBeLessThanOrEqual(2);

            // In a narrow place the actions scroll with the rest, and the colour of a row is on them once.
            const narrow = await table(page, mode, 'wide', 400);
            await narrow.locator('tbody tr:nth-child(4)').evaluate((tr) => { tr.style.background = 'rgb(200 30 90 / 0.25)'; });
            await scrollTo(narrow, await furthest(narrow));
            for (const row of ['tbody tr:nth-child(2)', 'tbody tr:nth-child(4)']) {
                const seen = await colours(page, await emptyPlaces(narrow, row));
                expect(seen.length).toBeGreaterThan(3);
                expect(apart(seen), `let go: ${seen.join(' ')}`).toBeLessThanOrEqual(2);
            }

            for (const fill of [false, true]) {
                const rows = await grid(page, { mode, fill });
                await scrollTo(rows, 300);
                await same(rows, 'tbody tr:nth-child(3)', 'a row of a grid');
                await same(rows, 'thead tr', 'the header of a grid');
                await page.unrouteAll();
            }
        });
    }

    test('the line under the header is one line, over the pinned columns too', async ({ page }) => {
        for (const fill of [true, false]) {
            const box = await grid(page, { fill });
            await page.addStyleTag({ content: ':root { --ui-border-subtle: rgb(200 30 30 / 0.4) !important; }' });
            await scrollTo(box, 300);
            // At every part of a pixel the page may stand at.
            for (const at of [0, 0.25, 0.5, 0.75]) {
                await page.locator('#around').evaluate((el, top) => { el.style.marginTop = `${top}px`; }, at);
                await scrollTo(box, 301);
                const end = await box.evaluate((el) => Math.round(el.querySelector('thead th')!.getBoundingClientRect().bottom));
                const spots = (await emptyPlaces(box, 'tbody tr:nth-child(1)')).map((spot) => spot.x);
                const rows = [-3, -2, -1, 0, 1, 2];
                const seen = await colours(page, rows.flatMap((y) => spots.map((x) => ({ x, y: end + y }))));
                const line = rows.map((_, i) => seen.slice(i * spots.length, (i + 1) * spots.length));
                for (const one of line) expect(apart(one), `fills ${fill}, at ${at}: ${line.map((each) => each.join(' ')).join(' | ')}`).toBeLessThanOrEqual(2);
                expect(line.filter(([first]) => apart([first, line[5][0]]) > 2 && apart([first, line[0][0]]) > 2), 'one pixel of it').toHaveLength(1);
            }
            await page.unrouteAll();
        }
    });

    test('the corner of a header that stays is over both the rows and the other headers', async ({ page }) => {
        const box = await grid(page, { fill: true });
        await box.evaluate((el) => { el.scrollTo(300, 200); });
        const over = await box.evaluate((el) => [...el.querySelectorAll('thead [ui-pin]')].map((cell) => {
            const at = cell.getBoundingClientRect();
            const hit = document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2)!;
            return Math.round(at.top - el.getBoundingClientRect().top - el.clientTop) + ' ' + (hit.closest('[ui-pin]') === cell);
        }));
        expect(over).toEqual(['0 true', '0 true', '0 true']);
        // Between the corners the header is over the rows, pinned ones too.
        expect(await box.evaluate((el) => {
            const head = el.querySelector('thead th:not([ui-pin])')!.getBoundingClientRect();
            const at = el.getBoundingClientRect();
            return document.elementFromPoint(at.left + at.width / 2, head.top + head.height / 2)!.closest('thead') !== null;
        })).toBe(true);
    });

    test('the menu of a row opens whole, over the pinned cells of the next ones', async ({ page }) => {
        const box = await table(page, 'light', 'wide', 620);
        for (const left of [0, 330]) {
            await scrollTo(box, left);
            await box.getByRole('button', { name: 'Actions for Jane Doe' }).click();
            const items = page.getByRole('menuitem');
            await expect(items).toHaveCount(3);
            await expect(items.first()).toBeVisible();
            expect(await items.evaluateAll((all) => all.map((item) => {
                const at = item.getBoundingClientRect();
                return [[at.left + 8, at.top + 8], [at.right - 8, at.bottom - 8]].every(([x, y]) => item.contains(document.elementFromPoint(x, y)));
            })), `scrolled ${left}`).toEqual([true, true, true]);
            await page.keyboard.press('Escape');
            await expect(items.first()).toBeHidden();
        }
    });

    test('rows that change and come while it is scrolled are pinned as the others', async ({ page }) => {
        const box = await grid(page);
        await scrollTo(box, 300);
        const before = await places(box);
        const rows = [{ ...PEOPLE[0], id: 'new', name: 'Somebody New' }, { ...PEOPLE[0], city: 'Lviv' }, ...PEOPLE.slice(1, 20)];
        await tell(page, rows);
        await expect(box.locator('tbody tr').first()).toContainText('Somebody New');
        expect(await box.evaluate((el) => el.scrollLeft)).toBe(300);
        for (const row of ['tbody tr:nth-child(1)', 'tbody tr:nth-child(2)', 'tbody tr:nth-child(3)']) {
            const at = await places(box, row);
            expect([at['start-1'], at['start-2'], at['end-1']], row).toEqual([before['start-1'], before['start-2'], before['end-1']]);
        }
        // The rows that did not change were not touched for it: what has the focus in one keeps it.
        const open = box.locator('[data-ui-grid-row-id="row-5"] a');
        await open.evaluate((link) => (link as HTMLElement).focus({ preventScroll: true }));
        await tell(page, [rows[0], { ...rows[1], city: 'Kyiv' }, ...rows.slice(3)]);
        await expect(box.locator('tbody tr').nth(1)).toContainText('Kyiv');
        await expect(open).toBeFocused();
        // Wider than the column was: the next one still begins where it ends, and the header over it.
        await tell(page, [{ ...rows[0], name: 'Wolfeschlegelsteinhausenbergerdorff' }, ...rows.slice(1)]);
        await expect(box.locator('tbody tr').first()).toContainText('Wolfe');
        await expect.poll(async () => (await places(box, 'thead tr'))['start-2']).toEqual((await places(box))['start-2']);
    });

    test('a table drawn again by a live update is pinned again', async ({ page }) => {
        const box = await table(page);
        await scrollTo(box, 330);
        const before = await places(box);
        // What a morph to the markup of the server does: nothing of the script's is in it.
        await box.evaluate((el) => { el.removeAttribute('ui-scrolls'); el.removeAttribute('style'); });
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
        expect(await box.evaluate((el) => el.scrollLeft)).toBe(330);
        expect(await places(box)).toEqual(before);
        // Its header is another one, and then its actions are not pinned any more.
        await box.evaluate((el) => { const head = el.querySelector('thead tr')!; head.replaceWith(head.cloneNode(true)); });
        await expect.poll(() => places(box, 'thead tr')).toEqual(before);
        await box.evaluate((el) => { el.querySelectorAll('[ui-pin="end-1"]').forEach((cell) => cell.removeAttribute('ui-pin')); });
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2');
    });

    test('a table that had nothing to pin is pinned when a live update brings it columns', async ({ page }) => {
        const box = await table(page);
        const whole = await box.evaluate((el) => {
            const was = el.innerHTML;
            el.querySelectorAll('tr > :not(:first-child)').forEach((cell) => cell.remove());
            el.querySelectorAll('[ui-pin]').forEach((cell) => cell.removeAttribute('ui-pin'));
            return was;
        });
        await expect(box).not.toHaveAttribute('ui-scrolls');
        await box.evaluate((el, html) => { el.innerHTML = html; }, whole);
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
    });

    test('rows with the same id, and an id that is a word of the language, are each drawn once', async ({ page }) => {
        const box = await grid(page, { width: 2200 });
        const names = () => box.evaluate((el) => [...el.querySelectorAll('tbody tr td:nth-child(3)')].map((cell) => cell.textContent));
        const rows = [['a', 'A first'], ['a', 'A second'], ['constructor', 'C'], ['__proto__', 'P'], ['b', 'B']].map(([id, name]) => ({ ...PEOPLE[0], id, name }));
        for (const city of ['Lviv', 'Kyiv', 'Kyiv']) {
            await tell(page, [...rows.slice(0, 4), { ...rows[4], city }]);
            await expect(box.locator('tbody tr').last()).toContainText(city);
            expect(await names()).toEqual(['A first', 'A second', 'C', 'P', 'B']);
        }
        await tell(page, [rows[4], rows[1], rows[0]]);
        await expect.poll(names).toEqual(['B', 'A second', 'A first']);
    });

    for (const width of [820, 2200]) {
        test(`the bar of a row that a live update changed shows in a place ${width} wide`, async ({ page }) => {
            const box = await grid(page, { width, motion: true });
            expect(await box.evaluate((el) => el.hasAttribute('ui-scrolls'))).toBe(width === 820);
            // On rows with a colour of their own, which a pinned cell draws over its surface.
            await page.addStyleTag({ content: '[data-ui-grid-v2] { --ui-accent-brand: rgb(255 0 255); } [data-ui-grid-v2] tbody tr { background: rgb(210 230 210); } [data-ui-grid-v2] tbody td { background: inherit; }' });
            const wide = async () => (await places(box, 'thead tr'))['start-2'];
            const before = await wide();
            // The long names go, and the column is narrower: the table is measured again while the bar is there.
            await tell(page, PEOPLE.map((person, i) => ({ ...person, name: `Person Number ${i + 1}` })));
            await expect(box.locator('tbody tr').nth(3)).toContainText('Person Number 4');
            await box.evaluate(() => new Promise((later) => setTimeout(later, 150)));
            expect(await wide()).not.toEqual(before);
            // Near its beginning, however long the browser takes for a picture.
            await page.evaluate(() => document.getAnimations().forEach((animation) => { animation.pause(); animation.currentTime = 100; }));
            const spots = await box.evaluate((el) => [4, 3].map((nth) => { const at = el.querySelector(`tbody tr:nth-child(${nth})`)!.getBoundingClientRect(); return { x: at.left + 1, y: at.top + at.height / 2 }; }));
            const [bar, other] = await colours(page, spots, 'allow');
            expect(apart([bar, other]), `${bar} beside ${other}`).toBeGreaterThan(40);
        });
    }

    test('an update of every row leaves the list where it was scrolled to', async ({ page, browserName }) => {
        const box = await grid(page, { fill: true, motion: true });
        await box.evaluate((el) => { el.scrollTo(200, 400); });
        await tell(page, PEOPLE.map((person) => ({ ...person, seats: person.seats + 100 })));
        await expect(box.locator('tbody tr').nth(12)).toContainText('115');
        expect(await box.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([200, 400]);
        // A row that comes above does not move the ones in sight, in a browser that holds on to them.
        if (await page.evaluate(() => CSS.supports('overflow-anchor', 'auto'))) {
            const seen = () => box.locator('[data-ui-grid-row-id="row-8"]').evaluate((row) => Math.round(row.getBoundingClientRect().top));
            await box.evaluate((el) => { el.scrollTop = 500; });
            await scrollTo(box, 200);
            const top = await seen();
            await tell(page, [{ ...PEOPLE[0], id: 'new', name: 'Somebody New' }, ...PEOPLE.map((person) => ({ ...person, seats: person.seats + 100 }))]);
            await expect(box.locator('tbody tr').first()).toContainText('Somebody New');
            await expect.poll(seen).toBe(top);
        }
        await page.unrouteAll();
        // At the end of it, where the rows are higher with the pins than without: the actions take several lines.
        const high = await grid(page, { fill: true, width: 560, open: 'Send the invoice of this month to the customer once more' });
        const end = await high.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
        // A column gets wider by it, and the table is measured again with the pins off.
        await tell(page, PEOPLE.map((person) => ({ ...person, plan: 'business-plus-and-more' })));
        await expect(high.locator('tbody tr').last()).toContainText('plus-and-more');
        await high.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(drawn)))));
        // To a part of a pixel. Safari finds the table a line of text lower in its first layout of the new rows.
        expect(Math.abs(await high.evaluate((el) => el.scrollTop) - end)).toBeLessThan(browserName === 'webkit' ? 20 : 1);
        await page.unrouteAll();
        // And a page as long as its grid.
        const long = await grid(page, { motion: true });
        await page.addStyleTag({ content: 'body > :not(#around) { display: none !important; }' });
        await page.evaluate(() => window.scrollTo(0, 700));
        await tell(page, PEOPLE.map((person) => ({ ...person, seats: person.seats + 100 })));
        await expect(long.locator('tbody tr').last()).toContainText('132');
        expect(Math.abs(await page.evaluate(() => window.scrollY) - 700)).toBeLessThan(browserName === 'webkit' ? 20 : 1);
    });

    test('a scrollbar that comes with higher rows does not make it flicker', async ({ playwright, browserName, launchOptions, baseURL }) => {
        // Scrollbars that take room, which a browser under test hides.
        const browser = await playwright[browserName].launch({ ...launchOptions, ignoreDefaultArgs: ['--hide-scrollbars'] });
        try {
            const page = await browser.newPage({ baseURL });
            const box = await grid(page, { fill: true, width: 488, select: false, fields: ['name', 'company', 'email', 'plan', 'total'] });
            await tell(page, PEOPLE.slice(0, 8).map((person, i) => ({ ...person, name: `Oleksandra Bondarenko Kovalchuk ${i}` })));
            await expect(box.locator('tbody tr')).toHaveCount(8);
            expect(await box.evaluate(async (el) => {
                const around = document.querySelector('#around') as HTMLElement;
                const drawn = () => new Promise((done) => requestAnimationFrame(done));
                const restless: string[] = [];
                for (const width of [484, 490, 820]) {
                    around.style.width = `${width}px`;
                    for (let height = 430; height <= 880; height += 30) {
                        around.style.setProperty('--fill-height', `${height}px`);
                        for (let i = 0; i < 4; i++) await drawn();
                        const seen = new Set<string>();
                        for (let i = 0; i < 6; i++) { await drawn(); seen.add(`${el.getAttribute('ui-scrolls')} ${el.clientWidth}`); }
                        if (seen.size > 1) restless.push(`${width}x${height}: ${[...seen].join(' <> ')}`);
                    }
                }
                return restless;
            })).toEqual([]);

            // And one of what the table is in, which takes the room from all of it.
            const table = await grid(page, { width: 488, select: false, fields: ['name', 'company', 'email', 'plan', 'total'] });
            await tell(page, PEOPLE.slice(0, 8).map((person, i) => ({ ...person, name: `Oleksandra Bondarenko Kovalchuk ${i}` })));
            await expect(table.locator('tbody tr')).toHaveCount(8);
            expect(await table.evaluate(async (el) => {
                const around = document.querySelector('#around') as HTMLElement;
                const drawn = () => new Promise((done) => requestAnimationFrame(done));
                const restless: string[] = [];
                around.style.overflow = 'auto';
                for (const width of [484, 490]) {
                    around.style.width = `${width}px`;
                    for (let height = 590; height <= 950; height += 20) {
                        around.style.height = `${height}px`;
                        for (let i = 0; i < 4; i++) await drawn();
                        const seen = new Set<string>();
                        for (let i = 0; i < 6; i++) { await drawn(); seen.add(`${el.getAttribute('ui-scrolls')} ${el.clientWidth}`); }
                        if (seen.size > 1) restless.push(`${width}x${height}: ${[...seen].join(' <> ')}`);
                    }
                }
                return restless;
            }), 'a scrollbar around it').toEqual([]);
        } finally {
            await browser.close();
        }
    });

    test('a window that is being resized does not take the pins off at every step', async ({ page }) => {
        const box = await grid(page);
        expect(await box.evaluate(async (el) => {
            const around = document.querySelector('#around') as HTMLElement;
            const drawn = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            let off = 0;
            new MutationObserver((all) => { off += all.length; }).observe(el, { attributeFilter: ['ui-scrolls'] });
            for (let width = 810; width >= 600; width -= 10) { around.style.width = `${width}px`; await drawn(); }
            return [off, el.getAttribute('ui-scrolls')];
        })).toEqual([0, 'start-1 start-2 end-1']);
    });

    test('a long action goes on in the next line, whole', async ({ page, browserName }) => {
        for (const width of [560, 820]) {
            const box = await grid(page, { width, open: 'Send the invoice of this month to the customer once more' });
            await scrollTo(box, await furthest(box));
            expect(await box.evaluate((el) => [...el.querySelectorAll('tbody tr:nth-child(2) [data-ui-grid-row-action]')].map((action) => {
                const at = action.getBoundingClientRect();
                const cell = action.closest('td')!.getBoundingClientRect();
                return at.left >= cell.left && at.right <= cell.right && at.bottom <= cell.bottom && at.right <= el.getBoundingClientRect().right && cell.width <= el.clientWidth / 2;
            })), `in ${width}`).toEqual([true, true]);
            await page.unrouteAll();
        }
        // A row of buttons that does not wrap: whole words, and none of them cut.
        const box = await table(page, 'light', 'wide', 520);
        await box.evaluate((el) => { el.querySelectorAll('tbody [ui-pin="end-1"] [ui-pin-box]').forEach((holds) => { holds.innerHTML = '<div style="display:flex;gap:8px"><button>Edit</button><button>Duplicate</button><button>Delete</button></div>'; }); });
        await scrollTo(box, 200);
        expect(await box.evaluate((el) => [...el.querySelectorAll('tbody tr:nth-child(2) [ui-pin="end-1"] button')].map((button) => {
            const at = button.getBoundingClientRect();
            return [button.getClientRects().length === 1 && at.height < 40, at.right <= el.getBoundingClientRect().right, button.contains(document.elementFromPoint(at.right - 2, at.top + at.height / 2))];
        }))).toEqual([[true, true, true], [true, true, true], [true, true, true]]);
        // Links too; and of so many that they would leave nothing beside them, only the first column stays.
        const put = (what: string) => box.evaluate((el, html) => { el.querySelectorAll('tbody [ui-pin="end-1"] [ui-pin-box]').forEach((holds) => { holds.innerHTML = `<div style="display:flex;gap:8px">${html}</div>`; }); }, what);
        await put('<a href="#">Edit</a><a href="#">Duplicate</a><a href="#">Delete</a>');
        expect(await box.evaluate((el) => [...el.querySelectorAll('tbody tr:nth-child(2) [ui-pin="end-1"] a')].map((link) => link.getBoundingClientRect().height < 30))).toEqual([true, true, true]);
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
        await put('<button>Edit</button><button>Duplicate</button><button>Archive</button><button>Send</button><button>Delete</button>');
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2');
        await put('<button>Edit</button>');
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
        // One of two that nothing breaks. In Safari the column is not wider for it, unless they are in one element.
        if (browserName === 'webkit') return;
        await box.evaluate((el) => { el.querySelectorAll('tbody [ui-pin="end-1"] [ui-pin-box]').forEach((holds) => { holds.innerHTML = '<button style="white-space:nowrap">Send the invoice again</button> <button>Edit</button>'; }); });
        await expect.poll(() => box.evaluate((el) => { const button = el.querySelector('tbody tr:nth-child(2) [ui-pin="end-1"] button')!; return button.getBoundingClientRect().right <= button.closest('td')!.getBoundingClientRect().right - 8; })).toBe(true);
    });

    test('a long address in a column pinned at the end goes on in the next line, and the actions stay', async ({ page }) => {
        const box = await grid(page, { width: 700, pins: { email: 'end' }, formats: { email: 'url' } });
        await tell(page, PEOPLE.map((person, i) => ({ ...person, email: i === 4 ? `https://example.test/${'customers'.repeat(6)}` : 'https://example.test/a' })));
        await expect(box.locator('tbody tr').nth(4)).toContainText('customerscustomers');
        await settled(box);
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1 end-2');
        const [from, to] = (await places(box, 'tbody tr:nth-child(5)'))['end-2'];
        expect(to - from).toBeLessThan(200);
    });

    test('a table of one\'s own is pinned in the colours it has, and one that is gone breaks no other', async ({ page }) => {
        await table(page);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await page.evaluate(() => {
            const row = (cell: string, text: string) => `<tr><${cell} ui-pin="start-1"><div ui-pin-box>${text}</div></${cell}>${Array.from({ length: 9 }, (_, i) => `<${cell}>Column&nbsp;number&nbsp;${i}</${cell}>`).join('')}</tr>`;
            const main = document.createElement('main');
            main.style.cssText = 'position:fixed;inset:0 auto auto 0;width:600px;z-index:99999;background:var(--ui-surface-page)';
            main.innerHTML = ['one', 'two'].map((name) => `<div id="${name}" ui-pins style="overflow:auto"><table style="border-collapse:separate;border-spacing:0"><thead>${row('th', 'Invoice')}</thead><tbody>${row('td', 'INV-2041')}${row('td', 'INV-2042')}</tbody></table></div>`).join('');
            document.body.append(main);
        });
        const [one, two] = [page.locator('#one'), page.locator('#two')];
        for (const box of [one, two]) await expect(box).toHaveAttribute('ui-scrolls', 'start-1');
        await scrollTo(two, 200);
        for (const row of ['thead tr', 'tbody tr:nth-child(1)']) {
            const seen = await colours(page, await emptyPlaces(two, row));
            expect(apart(seen), `${row}: ${seen.join(' ')}`).toBeLessThanOrEqual(2);
        }
        // The first one is hidden and loses its table; then the place of both gets another colour.
        await one.evaluate((el) => { el.style.display = 'none'; });
        await one.evaluate((el) => new Promise((drawn) => requestAnimationFrame(() => { el.replaceChildren(); requestAnimationFrame(drawn); })));
        await page.evaluate(() => { document.querySelector<HTMLElement>('body > main:last-child')!.style.background = 'rgb(40 150 60)'; });
        await expect.poll(async () => apart(await colours(page, await emptyPlaces(two, 'tbody tr:nth-child(1)'))), 'another colour around both').toBeLessThanOrEqual(2);
        expect(errors).toEqual([]);
    });

    test('the ring of the focus goes all around the table', async ({ page }) => {
        const ring = 'rgb(255, 0, 255)';
        for (const box of [() => table(page), () => grid(page, { fill: true })]) {
            const own = await box();
            await page.addStyleTag({ content: `:root, [ui-component], [data-ui-grid-v2] { --ui-focus-ring: ${ring} !important; }` });
            await scrollTo(own, 200);
            // By the keyboard: what the mouse focuses has no ring.
            await page.keyboard.press('Shift');
            await own.evaluate((el) => (el as HTMLElement).focus({ focusVisible: true } as FocusOptions));
            const spots = await own.evaluate((el) => {
                const at = el.getBoundingClientRect();
                const middle = at.top + at.height / 2;
                return [[at.left + 1, middle], [at.right - 1, middle], [at.left + 40, at.top + 1], [at.right - 40, at.top + 1], [at.left + 40, at.bottom - 1], [at.right - 40, at.bottom - 1]].map(([x, y]) => ({ x, y }));
            });
            expect(await colours(page, spots)).toEqual(spots.map(() => '255,0,255'));
        }
        // In something that scrolls it is cut where the table is.
        const own = await table(page);
        await page.addStyleTag({ content: `:root, [ui-component] { --ui-focus-ring: ${ring} !important; }` });
        const over = await own.evaluate((el) => {
            const frame = el.closest('[ui-component="table"]')!;
            const scroller = document.createElement('div');
            scroller.style.cssText = 'height:120px;overflow:auto';
            frame.replaceWith(scroller);
            scroller.append(frame);
            scroller.scrollTop = 40;
            (el as HTMLElement).focus({ focusVisible: true, preventScroll: true } as FocusOptions);
            const at = scroller.getBoundingClientRect();
            return [{ x: at.left + 1, y: at.top - 6 }, { x: at.left + 1, y: at.bottom + 6 }, { x: at.left + 1, y: at.top + 60 }];
        });
        expect((await colours(page, over)).map((colour) => colour === '255,0,255')).toEqual([false, false, true]);
    });

    test('a menu of one\'s own, which opens out of its cell, is over the pinned cells of the next rows', async ({ page }) => {
        const box = await table(page, 'light', 'wide', 620);
        expect(await box.evaluate((el) => {
            const cell = el.querySelector('tbody tr:nth-child(1) [ui-pin="end-1"]')!;
            cell.innerHTML = '<details open style="position:relative"><summary>Menu</summary><div style="position:absolute;right:0;top:100%;width:80px;height:90px;background:red"></div></details>';
            const menu = cell.querySelector('div')!;
            const at = menu.getBoundingClientRect();
            return [0.1, 0.5, 0.9].map((part) => document.elementFromPoint(at.right - 20, at.top + at.height * part) === menu);
        })).toEqual([true, true, true]);
    });

    test('whether it is pinned depends on the width of its place, not on the one before', async ({ page }) => {
        const box = await grid(page, { fields: ['id', 'name', 'company', 'city', 'plan', 'seats'], width: 1000 });
        const people = PEOPLE.map((person) => ({ ...person, name: 'Oleksandra Bondarenko-Kovalchuk of the Northern Department' }));
        await tell(page, people);
        await expect(box.locator('tbody tr').first()).toContainText('Oleksandra');
        const widths = Array.from({ length: 16 }, (_, i) => 1020 - i * 40);
        const held = async (width: number) => {
            await page.locator('#around').evaluate((el, px) => { el.style.width = `${px}px`; }, width);
            await box.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(drawn)))));
            return box.getAttribute('ui-scrolls');
        };
        const narrower: (string | null)[] = [];
        for (const width of widths) narrower.push(await held(width));
        const wider: (string | null)[] = [];
        for (const width of [...widths].reverse()) wider.unshift(await held(width));
        expect(new Set(narrower).size, 'it both fits and does not').toBeGreaterThan(1);
        expect(wider).toEqual(narrower);
        // Nor on the rows before: these names were one long word, and as wide as a pinned column may be, too.
        const fits = widths[narrower.lastIndexOf(null)];
        await tell(page, PEOPLE.map((person) => ({ ...person, name: 'Donaudampfschifffahrtselektrizitätenhauptbetriebswerkbau' })));
        await expect(box.locator('tbody tr').first()).toContainText('Donau');
        expect(await held(560)).toBe('start-1 start-2 end-1');
        await tell(page, people);
        await expect(box.locator('tbody tr').first()).toContainText('Oleksandra');
        expect(await held(fits)).toBeNull();
    });

    test('hidden and shown again, it is at once as it was', async ({ page }) => {
        const box = await grid(page);
        await scrollTo(box, 200);
        const before = await places(box);
        await page.locator('#around').evaluate((el) => { el.style.display = 'none'; });
        await page.waitForTimeout(100);
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2 end-1');
        await page.locator('#around').evaluate((el) => { el.style.display = ''; });
        expect(await places(box)).toEqual(before);

        // Drawn by the server meanwhile, and its actions are not pinned any more. In a table whose lines do not
        // wrap no column has another width for it, as long as none is as wide as it may be.
        await page.unrouteAll();
        const own = await table(page, 'light', 'wide', 620);
        await own.evaluate((el) => { el.querySelectorAll('tbody [ui-pin="start-2"] [ui-pin-box]').forEach((holds) => { holds.textContent = 'Ann Lee'; }); });
        await scrollTo(own, 200);
        const show = (shown: boolean) => own.evaluate((el, display) => { (el.closest('[ui-component="table"]') as HTMLElement).style.display = display; }, shown ? '' : 'none');
        for (const pins of ['start-1 start-2 end-1', 'start-1 start-2']) {
            await show(false);
            await own.evaluate((el, held) => {
                el.removeAttribute('ui-scrolls');
                el.removeAttribute('style');
                if (!held.includes('end')) el.querySelectorAll('[ui-pin="end-1"]').forEach((cell) => cell.removeAttribute('ui-pin'));
            }, pins);
            await page.waitForTimeout(100);
            await show(true);
            await expect(own).toHaveAttribute('ui-scrolls', pins);
            await expect.poll(async () => (await places(own))['start-2'][0]).toBeGreaterThan(0);
        }
    });

    test('a table that fits is left as it is, and pinned when its place gets narrower', async ({ page }) => {
        const fits = { fields: ['id', 'name', 'city'], width: 900 };
        const box = await grid(page, fits);
        const untouched = () => box.evaluate((el) => [el.hasAttribute('ui-scrolls'), /--pin/.test(el.getAttribute('style') ?? ''), [...el.querySelectorAll('[ui-pin]')].some((cell) => getComputedStyle(cell).position === 'sticky')]);
        expect(await untouched()).toEqual([false, false, false]);
        const look = () => box.evaluate((el) => [...el.querySelectorAll('tr, th, td, td *, th *')].map((part) => { const at = part.getBoundingClientRect(); const style = getComputedStyle(part); return [at.x, at.y, at.width, at.height, style.background, style.border, style.zIndex].join(); }));
        const wide = await look();
        await page.locator('#around').evaluate((el) => { el.style.width = '300px'; });
        await expect(box).toHaveAttribute('ui-scrolls', 'start-1 start-2');
        await page.locator('#around').evaluate((el) => { el.style.width = '900px'; });
        await expect(box).not.toHaveAttribute('ui-scrolls');
        expect(await untouched()).toEqual([false, false, false]);
        expect(await look(), 'as it was').toEqual(wide);
    });

    for (const dir of [undefined, 'rtl'] as const) {
        test(`what the keyboard reaches is never under a pinned column, and a pinned cell does not move the table (${dir ?? 'ltr'})`, async ({ page }) => {
            const box = await grid(page, { dir });
            // A control in every cell of a row, so that Tab goes through all of it.
            await box.evaluate((el) => { [...(el.querySelector('tbody tr:nth-child(2)') as HTMLTableRowElement).cells].forEach((cell) => { if (!cell.hasAttribute('ui-pin')) { const button = document.createElement('button'); button.textContent = cell.textContent; cell.replaceChildren(button); } }); });
            for (const key of ['Tab', 'Shift+Tab']) {
                await box.evaluate((el, last) => { el.scrollLeft = 0; ([...el.querySelectorAll('tbody tr:nth-child(2) :is(a, button, input)')] as HTMLElement[]).at(last ? -1 : 0)!.focus(); }, key !== 'Tab');
                let was = await box.evaluate((el) => el.scrollLeft);
                for (let i = 0; i < 12; i++) {
                    await page.keyboard.press(key);
                    const now = await box.evaluate((el) => {
                        const focused = document.activeElement as HTMLElement;
                        const at = focused.getBoundingClientRect();
                        const whole = [at.left + 2, at.right - 2].every((x) => focused.contains(document.elementFromPoint(x, at.top + at.height / 2)));
                        return { what: focused.textContent, whole, pinned: focused.closest('[ui-pin]') !== null, left: el.scrollLeft };
                    });
                    expect(now.whole, `${key} ${i}: ${now.what}`).toBe(true);
                    if (now.pinned) expect(now.left, `${key} ${i}: ${now.what}`).toBe(was);
                    was = now.left;
                }
            }
            // And what a script asks the browser to show.
            await scrollTo(box, dir ? -400 : 400);
            expect(await box.evaluate((el) => {
                const covered = el.querySelector('tbody tr:nth-child(2) td:nth-child(4)')!;
                covered.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                const at = covered.getBoundingClientRect();
                return [at.left + 2, at.right - 2].map((x) => covered.contains(document.elementFromPoint(x, at.top + at.height / 2)));
            })).toEqual([true, true]);
        });
    }
});
