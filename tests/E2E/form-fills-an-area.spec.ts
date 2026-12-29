import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * platform.form in an area it fills (css/zones.css, css/form.css, js/form-runtime.js): its title and
 * what it says of a submit stay at the top, its buttons at the bottom, and only the fields scroll.
 * Wherever it stands it says whether it holds changes nobody saved. A window of the OS is such an
 * area.
 *
 * The playground's own form page is opened with one of its forms moved into an area. The forms are
 * the page's: its server checks and accepts what they send.
 */
const PAGE = '/ui-playground/components/form';
/** Which of the page's forms: one with every kind of control, one the server empties, one with files. */
type Which = 'controls' | 'lifecycle' | 'upload-form';
type Around = 'area' | 'heading' | 'heading in a wrapper' | 'section beside' | 'section beside in a wrapper' | 'main' | 'main in a wrapper' | 'two main' | 'main, only fields' | 'no area'
    | 'padded page' | 'padded page, main' | 'padded page, section beside' | 'frame' | 'frame, main' | 'frame, section beside' | 'inner area' | 'inner area, section beside';
type Labels = { reset?: string; cancel?: string; save?: 'none' };

/**
 * The page with its form as the content of `<main id="around">`, `height` high. The field `hidden` keeps its value in a hidden input,
 * as a control of its own would. A page that `asks` is a component around the form, with a button of its own to load a record, and
 * has one in the form that is no field, with a box of its own.
 */
async function open(page: Page, around: Around, { which = 'controls' as Which, height = 560, labels = {} as Labels, hidden = '', asks = false } = {}): Promise<Locator> {
    await page.addInitScript(({ around, which, height, labels, hidden, asks }) => {
        const told: string[] = [];
        Object.assign(window, { told });
        document.addEventListener('ui-form:dirty', (ev) => told.push(`dirty ${(ev as CustomEvent<{ dirty: boolean }>).detail.dirty}`));
        document.addEventListener('ui-form:cancel', (ev) => told.push(`cancel ${(ev.target as Element).getAttribute('data-ui-component')}`));
        document.addEventListener('readystatechange', () => {
            if (document.readyState !== 'interactive') return; // before the page's modules
            const form = (test: string) => document.querySelector(`[data-test="${test}"] [data-ui-component="platform.form"]`)!;
            const moved = form(which);
            if (hidden) moved.querySelector<HTMLInputElement>(`[data-ui-field-name="${hidden}"] [data-ui-part="input"]`)!.type = 'hidden';
            const area = document.createElement('main');
            area.id = 'around';
            if (around !== 'no area') area.setAttribute('ui-fill', '');
            const page = document.createElement('div');
            page.style.cssText = 'position:absolute;inset:0 0 auto;z-index:99999;background:var(--ui-surface-page)';
            area.style.cssText = `--fill-height:${height}px`;
            if (/^(padded|frame)/.test(around)) {
                page.style.padding = '24px';
                area.style.cssText += ';--fill-margin:-24px';
            }
            // A page with a top and a bottom of its own: between them another area.
            if (around.startsWith('frame')) area.innerHTML = '<div ui-zones><div ui-zone="top" id="frame-top">Order 7</div><div ui-zone="middle" ui-fill></div><div ui-zone="bottom" id="frame-bottom">3 lines</div></div>';
            // A component that fills the area, with an area of its own somewhere in it.
            if (around.startsWith('inner area')) area.innerHTML = '<div ui-zones><div ui-zone="middle"><div ui-fill style="--fill-height:300px"></div></div></div>';
            const holder = area.querySelector('[ui-fill]') ?? area;
            for (const [name, text] of Object.entries(labels)) holder.setAttribute(`ui-form-${name}`, text);
            const inside = around.includes('wrapper') ? holder.appendChild(document.createElement('div')) : holder;
            inside.setAttribute('sx-layout', 'stack');
            if (around !== 'main in a wrapper') inside.setAttribute('sx-gap', '4');
            if (around.startsWith('heading')) inside.innerHTML = '<meta name="session"><h1 style="margin:0;overflow:hidden">Order 7</h1><p role="alert" style="margin:0">Paid already.</p><dialog>Another</dialog>';
            if (around.includes('main')) {
                moved.setAttribute('ui-zones', 'main');
                inside.innerHTML = '<h1 style="margin:0">Order 7</h1><dl id="facts" style="margin:0;overflow:hidden;position:relative"><dt>Created</dt><dd>2 November</dd></dl>';
            }
            if (around === 'main, only fields') moved.querySelectorAll('[ui-zone="notice"], [ui-zone="bottom"]').forEach((zone) => zone.remove());
            inside.appendChild(moved);
            if (around.includes('section beside') || around.includes('main')) {
                const section = inside.appendChild(document.createElement('section'));
                section.id = 'section';
                section.style.minHeight = '400px';
                section.appendChild(form(which === 'lifecycle' ? 'controls' : 'lifecycle'));
            }
            if (around === 'two main') {
                const second = form('upload-form');
                second.setAttribute('ui-zones', 'main');
                inside.appendChild(second);
            }
            page.appendChild(area);
            if (asks) {
                const clicked = (part: string, of: string) => `<script type="application/json" data-ui-event-manifest>{"v":1,"c":"test.${of}","i":"uic_${of}","events":[{"p":"${part}","e":"click","ctx":"signed"}]}</script>`;
                page.setAttribute('data-ui-component', 'test.page');
                page.setAttribute('data-ui-component-instance-id', 'uic_page');
                page.insertAdjacentHTML('beforeend', `<button type="button" id="load" data-ui-part="load">Load</button>${clicked('load', 'page')}`);
                moved.querySelector('[data-ui-form-fields]')!.insertAdjacentHTML('beforeend', `<div data-ui-component="test.part" data-ui-component-instance-id="uic_part"><input type="checkbox" id="fill" data-ui-part="fill">${clicked('fill', 'part')}</div>`);
            }
            document.body.appendChild(page);
        });
    }, { around, which, height, labels, hidden, asks });
    await page.goto(PAGE, { waitUntil: 'networkidle' });

    return page.locator('#around');
}

/** The form that was moved, and what it is made of. */
const parts = (area: Locator) => {
    const form = area.locator('[data-ui-component="platform.form"]').first();
    const field = (name: string) => form.locator(`[data-ui-field-name="${name}"]`);

    return {
        form,
        field,
        input: (name: string) => field(name).locator('[data-ui-part="input"]'),
        said: (name: string) => field(name).locator('[data-ui-patch-target="validation-message"]'),
        fields: form.locator('[data-ui-form-fields]'),
        status: form.locator('[data-ui-patch-target="form-status"]'),
        save: form.locator('button[type="submit"]'),
        reset: form.locator('[data-ui-form-button="reset"]'),
        cancel: form.locator('[data-ui-form-button="cancel"]'),
    };
};

/** Where the edges are, in whole pixels, and how far things are scrolled. */
const at = (area: Locator) => area.evaluate((el) => {
    const form = el.querySelector('[data-ui-component="platform.form"]')!;
    const box = (part: string) => {
        const { left, top, right, bottom } = form.querySelector(part)!.getBoundingClientRect();

        return { left: Math.round(left), top: Math.round(top), right: Math.round(right), bottom: Math.round(bottom) };
    };
    const fields = form.querySelector('[data-ui-form-fields]')!;

    return {
        title: box('[ui-zone="top"]'),
        status: box('[data-ui-patch-target="form-status"]'),
        fields: box('[data-ui-form-fields]'),
        buttons: box('[data-ui-form-submit-row]'),
        scrolled: Math.round(fields.scrollTop),
        fieldsScroll: fields.scrollHeight > fields.clientHeight,
        area: el.getBoundingClientRect().height,
        areaScrolls: el.scrollHeight > el.clientHeight,
    };
});

const told = (page: Page) => page.evaluate(() => (window as unknown as { told: string[] }).told);
const HUG = '**/__semitexa_hug';
type Question = { semanticEvent?: string; correlationId?: string; payload?: { value?: unknown } };
type Patch = { op: string; target: { instance: string; part?: string; name?: string }; value?: string; attribute?: string };
/**
 * With status 0 it is lost on its way, with 502 a gateway answers for it, with 500 the server says that it failed. The page's stream
 * has the patches of a `late` one only then, those of a `slow` one keep the stream waiting that is opened for them, and the answer
 * itself comes `after` that. When the stream `failed` after so many of its patches, it brings them all itself, and says that the
 * stream may have one more.
 */
type Answer = { status?: number; late?: Promise<void>; slow?: Promise<void>; after?: Promise<void>; failed?: number; json: { patches?: Patch[] } & Record<string, unknown> };
/** How patches come: with the answer, or, to a page that has a stream, as frames of it that name the question. */
const WAYS = ['on the page\'s stream', 'in the answer itself'] as const;

/** Answers what `asks` picks of the events the page sends; the server answers the others. */
async function answer(page: Page, asks: (question: Question) => Promise<Answer | null> | Answer | null, way: (typeof WAYS)[number] = 'in the answer itself'): Promise<void> {
    const waiting: string[] = [];
    let opens: Promise<void> | undefined;
    if (way === 'on the page\'s stream') {
        await page.route(/\/__semitexa_kiss\?/, async (route) => {
            await opens;
            await route.fulfill({
                contentType: 'text/event-stream',
                body: `${waiting.splice(0).join('')}event: close\ndata: {"reason":"drain_complete","reconnect":false}\n\n`,
            });
        });
    }
    await page.route(HUG, async (route) => {
        const question = (route.request().postDataJSON() ?? {}) as Question;
        const answered = await asks(question);
        if (answered === null) return route.continue();
        const { late, slow, after, failed, ...said } = answered;
        opens = slow;
        if (way === 'in the answer itself') return route.fulfill(said);
        const all = said.json.patches ?? [];
        const frames = all.slice(0, failed).map((patch) => JSON.stringify({ _type: 'ui.patch', componentInstanceId: patch.target.instance, correlationId: question.correlationId, patch }));
        const bring = () => { waiting.push(...frames.map((frame) => `event: ui.patch\ndata: ${frame}\n\n`)); };
        if (late) void late.then(bring);
        else bring();
        await after;
        if (said.status === 0) return route.abort();
        if (said.status === 502) return route.fulfill({ status: 502, body: 'Bad gateway' });
        if (said.status === 500) return route.fulfill({ status: 500, json: { error: 'internal' } });

        const count = failed === undefined ? all.length : Math.min(failed + 1, all.length);

        return route.fulfill({ ...said, json: { ...said.json, patches: failed === undefined ? [] : all, streamedPatchCount: count } });
    });
}

/** The first `event` the page sends is refused as one signed too long ago. Gives the names of all that is sent. */
async function expired(page: Page, event: string): Promise<string[]> {
    // Signed again within the same second a context is the same text, and no news to the page.
    await page.waitForTimeout(1100);
    const sent: string[] = [];
    await answer(page, ({ semanticEvent = '' }) => {
        sent.push(semanticEvent);

        return semanticEvent === event && sent.filter((name) => name === event).length === 1
            ? { status: 422, json: { error: 'validation', message: 'Validation failed.', context: { errors: { signedContext: ['Signed context expired.'] } } } }
            : null;
    });

    return sent;
}

/** What the page planned for after what just happened has run. */
const settled = (page: Page) => page.evaluate(() => new Promise<void>((done) => { setTimeout(() => setTimeout(() => setTimeout(() => done()))); }));
const patches = (...list: Patch[]): Answer => ({ json: { kind: 'patch', patches: list, debug: {}, dispatchId: 'uid_test' } });
const instance = (component: Locator) => component.evaluate((el) => el.getAttribute('data-ui-component-instance-id')!);
/** What the server does to a field to have `value` in it: draws it again in its place, puts another there, or only sets the value. */
const OPS = ['morph', 'replace', 'setValue'] as const;
const written = (field: Locator, value: string, op: (typeof OPS)[number] = 'morph') => field.evaluate((el, { value, op }): Patch => {
    const instance = el.getAttribute('data-ui-component-instance-id')!;
    if (op === 'setValue') return { op, target: { instance, part: 'input' }, value };
    const copy = el.cloneNode(true) as Element;
    const input = copy.querySelector('[data-ui-part="input"]')!;
    if (input.matches('textarea')) input.textContent = value;
    else input.setAttribute('value', value);

    return { op, target: { instance }, value: copy.outerHTML };
}, { value, op });
/** The page's own script draws the element with this id of a component, or of its own, again: now, or as often as it hears `when`. */
const drawnAgain = (page: Page, html: string, when = '') => page.evaluate(({ html, when }) => {
    const draw = () => {
        const template = document.createElement('template');
        template.innerHTML = html;
        const next = template.content.firstElementChild!;
        const from = next.id !== '' ? document.getElementById(next.id) : document.querySelector(`[data-ui-component-instance-id="${next.getAttribute('data-ui-component-instance-id')}"]`);
        (window as unknown as { SemitexaUi: { morph(from: Element, to: Element): void } }).SemitexaUi.morph(from!, next);
    };
    if (when) document.addEventListener(when, draw);
    else draw();
}, { html, when });
const png = { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64') };
const values = (form: Locator) => form.evaluate((el) => (window as unknown as { SemitexaUi: { forms: { values(root: Element): Record<string, unknown> } } }).SemitexaUi.forms.values(el));

// Nothing the page runs may throw.
const thrown: string[] = [];
test.beforeEach(({ page }) => {
    thrown.length = 0;
    page.on('pageerror', ({ message }) => thrown.push(message));
});
test.afterEach(() => expect(thrown).toEqual([]));

test.describe('platform.form fills an area', () => {
    test.use({ viewport: { width: 900, height: 620 } });

    test('its title and its status stay at the top, its buttons at the bottom, and only the fields scroll', async ({ page }) => {
        const area = await open(page, 'area');
        const { form, fields, field } = parts(area);
        await expect(form.locator('[ui-zone="top"]')).toHaveCSS('padding', '12px 16px');
        await expect(form.locator('[ui-zone="notice"]')).toHaveCSS('padding', '8px 16px');
        await expect(form.locator('[ui-zone="bottom"]')).toHaveCSS('padding', '8px 16px');
        const before = await at(area);
        expect(before).toMatchObject({ title: { left: 0, top: 0, right: 900 }, buttons: { left: 0, right: 900, bottom: 560 }, scrolled: 0, fieldsScroll: true, area: 560, areaScrolls: false });
        expect(before.status.top).toBe(before.title.bottom);
        expect(before.fields.top).toBe(before.status.bottom);
        expect(before.fields.bottom).toBe(before.buttons.top);

        await fields.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        const { scrolled, ...after } = await at(area);
        expect(scrolled).toBeGreaterThan(200);
        expect({ ...after, scrolled: 0 }).toEqual(before);
        const last = (await field('density').boundingBox())!;
        expect(last.y + last.height).toBeLessThanOrEqual(before.buttons.top);
    });

    test('a status that says nothing takes no room, and an error it says is seen as one', async ({ page }) => {
        const area = await open(page, 'area', { which: 'upload-form' });
        const { status, save, form } = parts(area);
        const before = await at(area);
        expect(before.fields.top).toBe(before.title.bottom);
        expect(before.status.bottom).toBe(before.status.top);
        await expect(status).toHaveAttribute('role', 'status');

        await save.click();
        await expect(status).toHaveText('1 field needs attention.');
        const after = await at(area);
        expect(after.status.top).toBe(before.title.bottom);
        expect(after.fields.top).toBe(after.status.bottom);
        expect(after.fields.top).toBeGreaterThan(before.fields.top + 20);
        const danger = await form.evaluate((el) => {
            const probe = el.appendChild(document.createElement('i'));
            probe.style.color = 'var(--ui-state-danger)';

            return getComputedStyle(probe).color;
        });
        await expect(status).toHaveCSS('color', danger);
    });

    test('a heading in the page\'s wrapper stays above it, off the edges', async ({ page }) => {
        const area = await open(page, 'heading in a wrapper');
        const { title, buttons, areaScrolls } = await at(area);
        const heading = (await area.locator('h1').boundingBox())!;
        const alert = (await area.locator('[role="alert"]').boundingBox())!;
        expect(heading.x).toBe(16);
        expect(heading.y).toBe(16);
        expect(alert.x).toBe(16);
        expect(title.left).toBe(0);
        expect(title.top).toBe(Math.round(alert.y + alert.height) + 16);
        expect(buttons.bottom).toBe(560);
        expect(areaScrolls).toBe(false);
        await expect(parts(area).fields).toHaveCSS('padding', '16px');
    });

    test('an area too low for its title and a few fields scrolls whole', async ({ page }) => {
        const area = await open(page, 'area', { height: 240 });
        const { fields, area: height, areaScrolls } = await at(area);
        expect(height).toBe(240);
        expect(areaScrolls).toBe(true);
        expect(fields.bottom - fields.top).toBe(192);

        // And takes no room from what stands above it.
        for (const around of ['heading', 'heading in a wrapper'] as const) {
            const another = await page.context().newPage();
            const heading = await (await open(another, around, { height: 240 })).locator('h1').boundingBox();
            expect(heading!.height, around).toBeGreaterThan(20);
            await another.close();
        }
    });

    for (const around of ['section beside', 'section beside in a wrapper'] as const) {
        test(`beside anything more than a heading it is a part of the page (${around})`, async ({ page }) => {
            const area = await open(page, around, { labels: { reset: 'Undo', cancel: 'Leave', save: 'none' } });
            const { save, reset, cancel } = parts(area);
            const found = await at(area);
            expect(found.fieldsScroll).toBe(false);
            expect(found.area).toBeGreaterThan(1000);
            // As the page draws it: its status under the fields, its own button and no other.
            expect(found.status.top).toBeGreaterThan(found.fields.bottom);
            expect(found.buttons.top).toBeGreaterThan(found.status.bottom);
            await expect(save).toBeVisible();
            await expect(reset).toBeHidden();
            await expect(cancel).toBeHidden();
        });
    }

    test('an area inside of one is as high as its own place', async ({ page }) => {
        const area = await open(page, 'main');
        const inner = await area.evaluate((el) => {
            const place = el.querySelector('#section')!.appendChild(document.createElement('div'));
            place.style.cssText = 'height:200px;padding-inline:10px';
            const inside = place.appendChild(document.createElement('div'));
            inside.setAttribute('ui-fill', '');
            inside.append(el.querySelector('#section [data-ui-component="platform.form"]')!);

            return inside.getBoundingClientRect().height;
        });
        expect(inner).toBe(200);
    });

    test('on a page that pads itself the area goes to its edges, and only once it is filled', async ({ page }) => {
        const edges = (area: Locator) => area.evaluate((el) => {
            const { left, top, right } = el.getBoundingClientRect();

            return [left, top, right];
        });
        const area = await open(page, 'padded page');
        expect(await edges(area)).toEqual([0, 0, 900]);
        expect(await at(area)).toMatchObject({ title: { left: 0, top: 0, right: 900 }, buttons: { left: 0, right: 900, bottom: 560 }, area: 560, areaScrolls: false });

        for (const [around, expected] of [['padded page, main', [0, 0, 900]], ['padded page, section beside', [24, 24, 876]]] as const) {
            const another = await page.context().newPage();
            expect(await edges(await open(another, around)), around).toEqual(expected);
            await another.close();
        }

        // One that says nothing of a margin keeps the one it has: a dialog stands in the middle.
        const [left, right] = await area.evaluate((el) => {
            const dialog = document.body.appendChild(document.createElement('dialog'));
            dialog.setAttribute('ui-fill', '');
            dialog.style.cssText = 'width:300px;--fill-height:200px';
            dialog.append(el.querySelector('[data-ui-component="platform.form"]')!);
            dialog.showModal();
            const box = dialog.getBoundingClientRect();

            return [box.left, innerWidth - box.right];
        });
        expect(left).toBe(right);
        expect(left).toBeGreaterThan(200);
    });

    test('in a frame it fills what the page leaves between a top and a bottom of its own', async ({ page }) => {
        const area = await open(page, 'frame', { labels: { cancel: 'Leave' } });
        const { cancel, fields } = parts(area);
        const top = (await area.locator('#frame-top').boundingBox())!;
        const bottom = (await area.locator('#frame-bottom').boundingBox())!;
        expect([top.x, top.y, top.width]).toEqual([0, 0, 900]);
        expect([bottom.x, bottom.y + bottom.height, bottom.width]).toEqual([0, 560, 900]);
        const found = await at(area);
        expect(found).toMatchObject({ title: { left: 0, top: Math.round(top.height), right: 900 }, buttons: { left: 0, right: 900, bottom: Math.round(bottom.y) }, fieldsScroll: true, areaScrolls: false });
        await expect(fields).toHaveCSS('padding', '16px');
        await expect(cancel).toBeVisible();

        // Beside more there it is a part of the page, and what scrolls is the middle.
        const another = await page.context().newPage();
        const part = await open(another, 'frame, section beside', { labels: { cancel: 'Leave' } });
        expect(await at(part)).toMatchObject({ fieldsScroll: false, area: 560, areaScrolls: false });
        expect(await part.locator('[ui-zone="middle"][ui-fill]').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(700);
        await expect(parts(part).fields).toHaveCSS('padding', '0px');
        await expect(parts(part).cancel).toBeHidden();
        await expect(part.locator('#frame-bottom')).toBeInViewport();
        await another.close();
    });

    test('it looks as its own place says, whatever the component around it fills', async ({ page }) => {
        const labels = { reset: 'Undo', cancel: 'Leave', save: 'none' } as const;
        const alone = parts(await open(page, 'inner area', { labels }));
        await expect(alone.fields).toHaveCSS('padding', '16px');
        await expect(alone.cancel).toBeVisible();
        await expect(alone.save).toBeHidden();

        const beside = parts(await open(await page.context().newPage(), 'inner area, section beside', { labels }));
        await expect(beside.fields).toHaveCSS('padding', '0px');
        await expect(beside.reset).toBeHidden();
        await expect(beside.cancel).toBeHidden();
        await expect(beside.save).toBeVisible();

        const main = parts(await open(await page.context().newPage(), 'frame, main', { labels }));
        await expect(main.fields).toHaveCSS('padding', '0px');
        await expect(main.cancel).toBeVisible();
        await expect(main.save).toBeHidden();
    });

    test('outside of an area nothing of it changes', async ({ page }) => {
        const area = await open(page, 'no area', { labels: { reset: 'Undo', cancel: 'Leave', save: 'none' } });
        const { save, reset, cancel, fields } = parts(area);
        const found = await at(area);
        expect(found.fieldsScroll).toBe(false);
        expect(found.fields.top).toBe(found.title.bottom + 16);
        expect(found.status.top).toBe(found.fields.bottom + 16);
        expect(found.buttons.top).toBe(found.status.bottom + 16);
        await expect(fields).toHaveCSS('padding', '0px');
        await expect(save).toBeVisible();
        await expect(reset).toHaveCount(0);
        await expect(cancel).toHaveCount(0);
    });

    for (const around of ['main', 'main in a wrapper'] as const) {
        test(`the main form (${around}) keeps its status and its buttons at the edges, and all else scrolls`, async ({ page }) => {
            const area = await open(page, around, { labels: { reset: 'Undo', cancel: 'Leave' } });
            const { reset, cancel, save } = parts(area);
            const before = await at(area);
            expect(before).toMatchObject({ status: { left: 0, top: 0, right: 900 }, buttons: { left: 0, right: 900, bottom: 560 }, fieldsScroll: false, area: 560, areaScrolls: true });
            const heading = (await area.locator('h1').boundingBox())!;
            expect(heading.x).toBe(16);
            expect(heading.y).toBe(before.status.bottom + 16);

            const facts = (await area.locator('#facts').boundingBox())!;
            expect(facts.y).toBe(Math.round(heading.y + heading.height) + 16);
            expect(facts.height).toBeGreaterThan(40);

            await area.evaluate((el) => { el.scrollTop = 300; });
            const down = await at(area);
            expect(down.title.top).toBe(before.title.top - 300);
            expect([down.status, down.buttons]).toEqual([before.status, before.buttons]);
            // What goes under the two is not seen through them, nor over them, before the form in the page or after it.
            const seen = (y: number) => page.evaluate((y) => {
                const zone = document.elementFromPoint(40, y)?.closest('[ui-zone]');

                return zone?.closest('[ui-zones]')?.getAttribute('ui-zones') === 'main' ? zone.getAttribute('ui-zone') : 'something else';
            }, y);
            await area.evaluate((el, top) => { el.scrollTop = top; }, facts.y - 5);
            expect(await seen(12)).toBe('notice');
            for (const bar of ['[data-ui-patch-target="form-status"]', '[data-ui-form-submit-row]']) {
                await expect(parts(area).form.locator(bar)).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
                await expect(parts(area).form.locator(bar)).toHaveCSS('padding-left', '16px');
            }

            await area.locator('#section').evaluate((el) => { el.style.cssText += ';position:relative;min-height:900px'; });
            await area.evaluate((el) => { el.scrollTop = el.scrollHeight - el.clientHeight - 100; });
            expect([await seen(12), await seen(552)]).toEqual(['notice', 'bottom']);

            // The end: what follows the form ends above its buttons, and has its own beside its field.
            await area.evaluate((el) => { el.scrollTop = el.scrollHeight; });
            const end = await at(area);
            expect([end.status, end.buttons]).toEqual([before.status, before.buttons]);
            const section = (await area.locator('#section').boundingBox())!;
            expect(Math.round(section.y + section.height)).toBe(before.buttons.top - 16);
            const other = (await area.locator('#section button[type="submit"]').boundingBox())!;
            expect(other.y).toBeLessThan(section.y + section.height);
            await expect(area.locator('#section [data-ui-form-button]')).toHaveCount(0);
            for (const button of [reset, cancel, save]) await expect(button).toBeVisible();
        });
    }

    test('what the keyboard reaches in the main form does not stop under its status or its buttons', async ({ page }) => {
        const area = await open(page, 'main');
        const { form, input } = parts(area);
        const { status, buttons } = await at(area);
        // In sight for the browser, with an edge under the status or the buttons.
        const reached = async (name: string, under: 'status' | 'buttons') => {
            await area.evaluate((el, [name, under]) => {
                const input = el.querySelector(`[data-ui-field-name="${name}"] [data-ui-part="input"]`)!.getBoundingClientRect();
                const { top, bottom } = el.getBoundingClientRect();
                el.scrollTop += under === 'status' ? input.top - top - 4 : input.bottom - bottom + 4;
            }, [name, under]);
            const covered = (await input(name).boundingBox())!;
            expect(under === 'status' ? covered.y < status.bottom : covered.y + covered.height > buttons.top, `${name} is under the ${under}`).toBe(true);
            await input(name).focus();
            const { y, height } = (await input(name).boundingBox())!;

            return [y >= status.bottom, y + height <= buttons.top];
        };
        expect(await reached('category', 'status')).toEqual([true, true]);
        expect(await reached('terms', 'buttons')).toEqual([true, true]);
        await expect(form).toHaveAttribute('ui-zones', 'main');
    });

    test('the main form of a high area has its buttons at the bottom, too', async ({ page }) => {
        for (const around of ['main', 'main in a wrapper'] as const) {
            const window = await page.context().newPage();
            await window.setViewportSize({ width: 900, height: 2000 });
            const found = await at(await open(window, around, { height: 1900 }));
            expect(found.buttons.bottom, around).toBe(1900);
            expect(found.areaScrolls, around).toBe(false);
            await window.close();
        }
    });

    test('around the main form there is room, whatever it leaves out', async ({ page }) => {
        const silent = await open(page, 'main', { which: 'upload-form' });
        await expect(parts(silent).status).toHaveText('');
        expect((await silent.locator('h1').boundingBox())!.y).toBe(16);

        const another = await page.context().newPage();
        const bare = await open(another, 'main, only fields');
        expect((await bare.locator('h1').boundingBox())!.y).toBe(16);
        await bare.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        const last = (await bare.locator('#section').boundingBox())!;
        expect(Math.round(last.y + last.height)).toBe(560 - 16);
        await another.close();
    });

    test('of two main forms the first has the bottom', async ({ page }) => {
        const area = await open(page, 'two main', { labels: { cancel: 'Leave' } });
        await area.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        expect((await at(area)).buttons.bottom).toBe(560);
        const second = area.locator(':scope > [ui-zones="main"]').last();
        const row = second.locator('[data-ui-form-submit-row]');
        expect((await row.boundingBox())!.y).toBeLessThan(500);
        await expect(row).toHaveCSS('position', 'static');
        await expect(second.locator('[data-ui-form-button]')).toBeHidden();

        // Of those that are shown.
        await area.locator(':scope > [ui-zones="main"]').first().evaluate((el) => { (el as HTMLElement).hidden = true; });
        await expect(row).toHaveCSS('position', 'sticky');
        await expect(second.locator('[data-ui-form-button]')).toBeVisible();
    });

    test('on paper all of it is there', async ({ page }) => {
        for (const around of ['area', 'main'] as const) {
            const sheet = await page.context().newPage();
            const area = await open(sheet, around);
            await sheet.emulateMedia({ media: 'print' });
            const printed = await at(area);
            expect(printed.fieldsScroll, around).toBe(false);
            expect(printed.areaScrolls, around).toBe(false);
            expect(printed.fields.bottom - printed.fields.top, around).toBeGreaterThan(700);
            await expect(parts(area).form.locator('[data-ui-form-submit-row]')).toHaveCSS('position', 'static');
            await sheet.close();
        }
    });

    test('the area names what else stands at the bottom', async ({ page }) => {
        const some = await open(page, 'area', { labels: { cancel: 'Leave', save: 'none' } });
        await expect(parts(some).cancel).toBeVisible();
        await expect(parts(some).cancel).toHaveText('Leave');
        await expect(parts(some).reset).toHaveCount(0);
        await expect(parts(some).save).toBeHidden();

        for (const around of ['area', 'main', 'main in a wrapper'] as const) {
            const another = await page.context().newPage();
            const none = await open(another, around, { labels: { save: 'none' } });
            await expect(parts(none).form.locator('[data-ui-form-submit-row]'), around).toBeHidden();
            await another.close();
        }

        const third = await page.context().newPage();
        const all = await open(third, 'area', { labels: { reset: 'Undo', cancel: 'Leave' } });
        const row = parts(all).form.locator('[data-ui-form-submit-row] button');
        await expect(row).toHaveText(['Undo', 'Leave', 'Validate form']);
        const [undo, leave, save] = await row.evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().left));
        expect(undo).toBeLessThan(40);
        expect(leave).toBeGreaterThan(600);
        expect(save).toBeGreaterThan(leave);
        await third.close();
    });
});

test.describe('platform.form says whether it holds changes nobody saved', () => {
    test.use({ viewport: { width: 900, height: 900 } });

    test('a value typed is one, and typed back it is none', async ({ page }) => {
        const { form, input } = parts(await open(page, 'no area'));
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual([]);

        await input('summary').pressSequentially('ab');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('summary').press('Backspace');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('summary').press('Backspace');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual(['dirty true', 'dirty false']);
    });

    test('every kind of control has a value to lose, and a reset by the person gives them all back', async ({ page }) => {
        const area = await open(page, 'area', { labels: { reset: 'Undo' } });
        const { form, field, input, said, status, save, reset } = parts(area);
        const before = await values(form);
        const first = await status.textContent();
        const changes: Record<string, () => Promise<unknown>> = {
            summary: () => input('summary').fill('text'),
            category: () => input('category').selectOption('news'),
            channels: () => input('channels').selectOption(['web', 'feed']),
            tags: () => field('tags').getByLabel('PHP').check(),
            visibility: () => field('visibility').getByLabel('Private').check(),
            terms: () => input('terms').check(),
            notify: () => field('notify').getByRole('switch').check(),
            density: () => field('density').getByText('Compact').click(),
        };
        expect(Object.keys(before).sort()).toEqual(Object.keys(changes).sort());
        for (const [name, change] of Object.entries(changes)) {
            await change();
            await expect(form, name).toHaveAttribute('data-ui-form-dirty', '');
            await reset.click();
            await expect(form, name).not.toHaveAttribute('data-ui-form-dirty');
            expect(await values(form), name).toEqual(before);
        }

        // What was said of the values goes with them.
        await save.click();
        await expect(status).toHaveText('4 fields need attention.');
        await expect(said('summary')).toHaveText('This field is required.');
        await expect(input('summary')).toHaveAttribute('aria-invalid', 'true');
        await expect(input('summary')).toHaveAttribute('ui-state', 'invalid');
        await expect(form).toHaveAttribute('ui-state', 'invalid');
        await reset.click();
        await expect(status).toHaveText(first!);
        await expect(said('summary')).toHaveText('');
        await expect(input('summary')).not.toHaveAttribute('aria-invalid');
        await expect(input('summary')).not.toHaveAttribute('ui-state');
        await expect(form).not.toHaveAttribute('ui-state');
        // Nor are they counted when the next field is looked at.
        await input('category').selectOption('guides');
        await expect(status).toHaveText('1 field validated — looks good.');
    });

    test('a value kept in a hidden input is one as well, and a reset gives it back', async ({ page }) => {
        const { form, input, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' }, hidden: 'newsletter_email' }));
        const choose = (value: string) => input('newsletter_email').evaluate((el: HTMLInputElement, value) => {
            el.value = value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }, value);
        await choose('ada@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await expect(input('newsletter_email')).toHaveValue('');
        await choose('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        // The browser's own leaves it as it is, and it is still not saved.
        await form.locator(':scope > form').evaluate((el: HTMLFormElement) => el.reset());
        await settled(page);
        await expect(input('newsletter_email')).toHaveValue('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('what the server took is saved: nothing is held, and a reset gives it from then on', async ({ page }) => {
        const area = await open(page, 'area', { labels: { reset: 'Undo' } });
        const { form, field, input, save, reset } = parts(area);
        await input('summary').fill('First');
        await input('category').selectOption('guides');
        await input('channels').selectOption(['mail']);
        await field('tags').getByLabel('UI').check();
        await field('visibility').getByLabel('Private').check();
        await input('terms').check();
        await field('density').getByText('Spacious').click();
        const saved = await values(form);
        await save.click();
        await expect(form).toHaveAttribute('ui-state', 'valid');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await values(form)).toEqual(saved);

        await input('summary').fill('Second');
        await input('category').selectOption('news');
        await input('channels').selectOption([]);
        await field('tags').getByLabel('UI').uncheck();
        await field('visibility').getByLabel('Public').check();
        await input('terms').uncheck();
        await field('density').getByText('Compact').click();
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        expect(await values(form)).toEqual(saved);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect((await told(page)).at(-1)).toBe('dirty false');
    });

    test('what is ticked while a submit is on its way was not sent, whatever other form is sent meanwhile', async ({ page }) => {
        const area = await open(page, 'section beside');
        const { form, input, save } = parts(area);
        const target = { instance: await instance(form) };
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        let submits = 0;
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit' || ++submits > 1) return null;
            await slow;

            return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        });
        await input('summary').fill('First');
        await save.click();
        // A text field takes nothing more until the answer is there; a box does.
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await input('terms').check();
        await area.locator('#section button[type="submit"]').click();
        await expect.poll(() => submits).toBe(2);
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('terms').uncheck();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual(['dirty true', 'dirty false']);
    });

    test('what the page puts back while a submit is on its way was not sent', async ({ page }) => {
        const { form, input, save, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' } }));
        const target = { instance: await instance(form) };
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();
            await slow;

            return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        });
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect(input('newsletter_email')).toHaveJSProperty('readOnly', true);
        // The browser tells of no change of the fields.
        await form.locator(':scope > form').evaluate((el: HTMLFormElement) => el.reset());
        await expect(input('newsletter_email')).toHaveValue('');
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    for (const way of WAYS) {
        test(`what a field is told while a submit is on its way is what was sent, ${way}`, async ({ page }) => {
            const { form, field, input } = parts(await open(page, 'area', { which: 'lifecycle' }));
            const target = { instance: await instance(form) };
            const email = { instance: await instance(field('newsletter_email')), part: 'input' };
            let answerNow = () => {};
            const slow = new Promise<void>((done) => { answerNow = done; });
            let writes = 'ada@example.test';
            await answer(page, async ({ semanticEvent }) => {
                if (semanticEvent !== 'platform.form.submit') return patches({ op: 'setValue', target: email, value: writes });
                await slow;

                return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
            }, way);
            await input('newsletter_email').pressSequentially('Ada@Example.test');
            await form.locator(':scope > form').evaluate((el: HTMLFormElement) => el.requestSubmit());
            await expect(input('newsletter_email')).toHaveJSProperty('readOnly', true);
            await input('newsletter_email').blur();
            await expect(input('newsletter_email')).toHaveValue('ada@example.test');
            answerNow();
            await expect(form).not.toHaveAttribute('aria-busy');
            await settled(page);
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');

            // Told another value once that is saved, it holds one nobody sent.
            writes = 'lin@example.test';
            await input('newsletter_email').dispatchEvent('change');
            await expect(input('newsletter_email')).toHaveValue('lin@example.test');
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        });
    }

    for (const what of ['starts it anew', 'saves it']) {
        test(`what is changed after another part of the page ${what} was not in a submit on its way`, async ({ page }) => {
            const { form, input, save } = parts(await open(page, 'area', { asks: true }));
            const target = { instance: await instance(form) };
            const accepted: Patch = { op: 'dispatch', target, value: 'ui-form:accepted' };
            let answerNow = () => {};
            const slow = new Promise<void>((done) => { answerNow = done; });
            await answer(page, async ({ semanticEvent }) => {
                if (semanticEvent === 'test.page.click') return patches(what === 'saves it' ? accepted : { op: 'reset', target: { ...target, part: 'form' } });
                if (semanticEvent !== 'platform.form.submit') return patches();
                await slow;

                return patches(accepted);
            }, 'on the page\'s stream');
            await input('summary').fill('Text');
            await save.click();
            await expect(input('summary')).toHaveJSProperty('readOnly', true);
            await page.locator('#load').click();
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
            await expect(input('summary')).toHaveValue(what === 'saves it' ? 'Text' : '');
            await input('terms').check();
            answerNow();
            await expect(form).not.toHaveAttribute('aria-busy');
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await input('terms').uncheck();
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        });
    }

    for (const [after, status] of [['sixty others wait for theirs', 200], ['its own answer was lost', 0], ['a gateway answered for it', 502], ['the server failed after it had passed the patches on', 500]] as const) {
        test(`a patch by the page's stream answers what was asked, also when ${after}`, async ({ page }) => {
            const area = await open(page, 'section beside', { which: 'lifecycle' });
            const { form, field, input } = parts(area);
            const email = { instance: await instance(field('newsletter_email')) };
            const other = area.locator('#section [data-ui-field-name]').first();
            const theirs = patches({ op: 'setText', target: { instance: await instance(other), name: 'validation-message' }, value: 'Read' });
            let come = () => {};
            const late = new Promise<void>((done) => { come = done; });
            let answers = 0;
            await answer(page, ({ payload }) => payload?.value === 'Ada@Example.test'
                ? { ...patches({ op: 'setText', target: { ...email, name: 'validation-message' }, value: 'Read' }, { op: 'setValue', target: { ...email, part: 'input' }, value: 'ada@example.test' }), status, late }
                : ++answers > 60 ? theirs : { ...theirs, late: new Promise(() => {}) }, 'on the page\'s stream');
            const askTheOther = (times: number) => other.locator('[data-ui-part="input"]').evaluate((el, times) => {
                for (let i = 0; i < times; i++) el.dispatchEvent(new Event('change', { bubbles: true }));
            }, times);
            await input('newsletter_email').fill('Ada@Example.test');
            await input('newsletter_email').blur();
            await askTheOther(60);
            await expect.poll(() => answers).toBe(60);
            come();
            // The next answer opens the stream, and that brings what is late as well.
            await askTheOther(1);
            await expect(input('newsletter_email')).toHaveValue('ada@example.test');
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        });
    }

    test('a submit answered after the next one was sent has saved what it took along itself', async ({ page }) => {
        const { form, input, status, save, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' } }));
        const target = { instance: await instance(form) };
        let come = () => {};
        const late = new Promise<void>((done) => { come = done; });
        let submits = 0;
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();

            return ++submits === 1
                ? { ...patches({ op: 'dispatch', target, value: 'ui-form:accepted' }), late }
                : patches({ op: 'setText', target: { ...target, name: 'form-status' }, value: `Refused, ${submits}` });
        }, 'on the page\'s stream');
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect.poll(() => submits).toBe(1);
        // Answered, and the form may be used again. What the answer says is still to come by the stream.
        await input('newsletter_email').fill('lin@example.test');
        await save.click();
        await expect(status).toHaveText('Refused, 2');
        come();
        // The next answer opens the stream, and that brings what is late as well.
        await save.click();
        await expect(status).toHaveText('Refused, 3');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    for (const [what, submits, since, op, part = 'input'] of [
        ['what the server makes of a value is what each submit took along that had it', 2, null, 'setValue'],
        ['a field it draws again with another value is what each submit took along that had the first', 2, null, 'replace'],
        ['what the answer to a submit writes over a newer text is saved with it', 1, 'bea@example.test', 'setValue'],
        ['what it writes is saved also when the very same was typed meanwhile', 1, 'ada@example.test', 'setValue'],
        ['a newer text is not saved with it where it could not write', 1, 'bea@example.test', 'setValue', 'nowhere'],
    ] as const) {
        test(what, async ({ page }) => {
            const { form, field, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
            const target = { instance: await instance(form) };
            const email = { instance: await instance(field('newsletter_email')), part: 'input' };
            const drawn = await field('newsletter_email').evaluate((el) => {
                const copy = el.cloneNode(true) as Element;
                copy.querySelector('input')!.setAttribute('value', 'ada@example.test');

                return copy.outerHTML;
            });
            const writes: Patch = op === 'setValue' ? { op, target: { ...email, part }, value: 'ada@example.test' } : { op, target: { instance: email.instance }, value: drawn };
            await page.evaluate(() => document.addEventListener('ui-form:accepted', () => (window as unknown as { told: string[] }).told.push('accepted')));
            let come = () => {};
            const late = new Promise<void>((done) => { come = done; });
            let asked = 0;
            await answer(page, ({ semanticEvent }) => {
                if (semanticEvent !== 'platform.form.submit') return patches({ op: 'setAttribute', target: email, attribute: 'aria-invalid', value: 'false' });
                asked++;

                return { ...patches(writes, { op: 'dispatch', target, value: 'ui-form:accepted' }), late };
            }, 'on the page\'s stream');
            await input('newsletter_email').fill('Ada@Example.test');
            for (let times = 1; times <= submits; times++) {
                await expect(save).toBeEnabled();
                await save.click();
                await expect.poll(() => asked).toBe(times);
            }
            await expect(save).toBeEnabled();
            if (since !== null) await input('newsletter_email').fill(since);
            come();
            await input('newsletter_email').dispatchEvent('change');
            await expect.poll(async () => (await told(page)).filter((what) => what === 'accepted')).toHaveLength(submits);
            await settled(page);
            const written = part === 'input';
            await expect(input('newsletter_email')).toHaveValue(written ? 'ada@example.test' : 'bea@example.test');
            await expect(form.and(page.locator('[data-ui-form-dirty]'))).toHaveCount(written ? 0 : 1);
            expect(await told(page), 'known with the first acceptance').toEqual(['dirty true', ...(written ? ['dirty false'] : []), ...Array(submits).fill('accepted')]);
        });
    }

    test('what came by a stream before it failed is not done again by the answer, which has it as well', async ({ page }) => {
        const { form, field, input, said, status, save } = parts(await open(page, 'area'));
        const target = { instance: await instance(form), name: 'form-status' };
        const terms = { instance: await instance(field('terms')), name: 'validation-message' };
        let answerNow = () => {};
        const after = new Promise<void>((done) => { answerNow = done; });
        let submitted = false;
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches({ op: 'setText', target: terms, value: 'Read' });
            submitted = true;

            return { ...patches(...['one', 'two', 'three'].map((text): Patch => ({ op: 'append', target, value: `<b>${text}</b>` }))), failed: 1, after };
        }, 'on the page\'s stream');
        await save.click();
        await expect.poll(() => submitted).toBe(true);
        // Another answer opens the stream, and that brings what is there of the first.
        await input('terms').check();
        await expect(said('terms')).toHaveText('Read');
        await expect(status.locator('b')).toHaveText(['one']);
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await expect(status.locator('b')).toHaveText(['one', 'two', 'three']);
    });

    test('nor does a copy of it that comes later undo what was typed since, or add a thing twice, in a form or beside it', async ({ page }) => {
        const area = await open(page, 'area', { asks: true });
        const { form, field, input, said, save } = parts(area);
        const target = { instance: await instance(form) };
        const terms = { instance: await instance(field('terms')), name: 'validation-message' };
        const load = page.locator('#load');
        let come = () => {};
        const late = new Promise<void>((done) => { come = done; });
        const once = (list: Patch[]): Answer => ({ ...patches(...list), failed: 1, late });
        await answer(page, ({ semanticEvent }) => ({
            'platform.form.submit': once([{ op: 'reset', target: { ...target, part: 'form' } }, { op: 'dispatch', target, value: 'ui-form:accepted' }]),
            'test.page.click': once([{ op: 'append', target: { instance: 'uic_page', part: 'load' }, value: '<b>!</b>' }, { op: 'focus', target: { instance: 'uic_page', part: 'load' } }]),
        }[semanticEvent ?? ''] ?? patches({ op: 'setText', target: terms, value: 'Read' })), 'on the page\'s stream');
        await load.click();
        await expect(load).toHaveText('Load!');
        await input('summary').fill('First');
        await save.click();
        await expect(input('summary')).toHaveValue('');
        await input('summary').fill('Second');
        come();
        // The next answer opens the stream, and that brings what is late first.
        await input('terms').check();
        await expect(said('terms')).toHaveText('Read');
        await expect(input('summary')).toHaveValue('Second');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await expect(load).toHaveText('Load!');
    });

    test('what one field fills in another while a submit is on its way was not sent', async ({ page }) => {
        const { form, field, input, save, reset } = parts(await open(page, 'area', { labels: { reset: 'Undo' } }));
        const target = { instance: await instance(form) };
        const summary = { instance: await instance(field('summary')), part: 'input' };
        let answerNow = () => {};
        await answer(page, async ({ semanticEvent, payload }) => {
            if (semanticEvent !== 'platform.form.submit') return patches(...(payload?.value === true ? [{ op: 'setValue', target: summary, value: 'By the terms' }] : []));
            await new Promise<void>((done) => { answerNow = done; });

            return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        }, 'on the page\'s stream');
        await input('summary').fill('Text');
        await save.click();
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await input('terms').check();
        await expect(input('summary')).toHaveValue('By the terms');
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await input('terms').uncheck();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('summary')).toHaveValue('Text');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('what a field changed since is told was not sent, nor what a part that is no field fills in', async ({ page }) => {
        const { form, field, input, save, reset } = parts(await open(page, 'area', { labels: { reset: 'Undo' }, asks: true }));
        const target = { instance: await instance(form) };
        const summary = { instance: await instance(field('summary')), part: 'input' };
        const tags = field('tags').locator('input');
        const allTags: Patch = {
            op: 'replace',
            target: { instance: await instance(field('tags')) },
            value: await field('tags').evaluate((el) => {
                const copy = el.cloneNode(true) as Element;
                copy.querySelectorAll('input').forEach((tag) => tag.setAttribute('checked', ''));

                return copy.outerHTML;
            }),
        };
        const sent = await values(form);
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        await answer(page, async ({ semanticEvent, payload }) => {
            if (semanticEvent === 'test.part.click') return patches({ op: 'setValue', target: summary, value: 'By the part' });
            if (semanticEvent !== 'platform.form.submit') return patches(...(payload?.value === 'Text' ? [] : [allTags]));
            await slow;

            return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        }, 'on the page\'s stream');
        await input('summary').fill('Text');
        await save.click();
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await expect(tags.last()).not.toBeChecked();
        await tags.first().check();
        await expect(tags.last()).toBeChecked();
        await page.locator('#fill').check();
        await expect(input('summary')).toHaveValue('By the part');
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        expect(await values(form)).toEqual({ ...sent, summary: 'Text' });
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a submit on its way is known however much is asked in the meantime', async ({ page }) => {
        const area = await open(page, 'section beside');
        const { form, input, save } = parts(area);
        const target = { instance: await instance(form) };
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        const accepted = patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        let others = 0;
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent === 'platform.form.submit') {
                await slow;

                return accepted;
            }
            others++;

            // Announced, and never there.
            return { ...accepted, late: new Promise(() => {}) };
        }, 'on the page\'s stream');
        await input('summary').fill('First');
        await save.click();
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await input('terms').check();
        await area.locator('#section [data-ui-field-name] [data-ui-part="input"]').first().evaluate((el) => {
            for (let i = 0; i < 60; i++) el.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await expect.poll(() => others).toBeGreaterThanOrEqual(60);
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await expect.poll(async () => (await told(page)).length).toBeGreaterThan(0);
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        // All but the box is saved.
        await input('terms').uncheck();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('what is typed into a field that came while the submit was on its way was not sent', async ({ page }) => {
        const { form, field, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const target = { instance: await instance(form) };
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        let submits = 0;
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();
            submits++;
            await slow;

            return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });
        });
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect.poll(() => submits).toBe(1);
        await field('newsletter_email').evaluate((el) => {
            const note = el.cloneNode(true) as Element;
            note.setAttribute('data-ui-field-name', 'note');
            note.querySelector<HTMLInputElement>('[data-ui-part="input"]')!.readOnly = false;
            el.after(note);
        });
        await input('note').fill('For a month');
        answerNow();
        await expect(form).not.toHaveAttribute('aria-busy');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('what it refused is not saved', async ({ page }) => {
        const { form, input, save, status } = parts(await open(page, 'area', { which: 'lifecycle' }));
        await input('newsletter_email').fill('taken@example.test');
        await save.click();
        await expect(status).toHaveText('Not subscribed.');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        expect(await told(page)).toEqual(['dirty true']);
    });

    test('a form the server empties for the next entry holds nothing', async ({ page }) => {
        const { form, input, save, status } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const manifest = form.locator(':scope > script[data-ui-event-manifest]');
        const first = await manifest.textContent();
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect(status).toHaveText('Subscribed. Add another?');
        await expect(input('newsletter_email')).toHaveValue('');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('newsletter_email').fill('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');

        // The next entry goes with what came after the reset, in the same answer.
        await expect(manifest).not.toHaveText(first!);
        await save.click();
        await expect(input('newsletter_email')).toHaveValue('');
        await expect(status).toHaveText('Subscribed. Add another?');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a verdict on a field is no change of it, and is not told', async ({ page }) => {
        const { input, save, status } = parts(await open(page, 'area', { which: 'lifecycle' }));
        await page.evaluate(() => {
            const seen: Record<string, boolean> = {};
            let told = false;
            document.addEventListener('semitexa:ui-update:before', () => { told = true; });
            document.addEventListener('semitexa:ui-patch:applied', (ev) => {
                seen[(ev as CustomEvent<{ patch: Patch }>).detail.patch.op] = told;
                told = false;
            });
            Object.assign(window, { seen });
        });
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect(status).toHaveText('Subscribed. Add another?');
        await expect(input('newsletter_email')).toHaveValue('');
        await expect.poll(() => page.evaluate(() => (window as unknown as { seen: Record<string, boolean> }).seen))
            .toEqual({ setText: false, setAttribute: false, dispatch: true, reset: true, replace: true });
    });

    test('cancel changes nothing, it is told', async ({ page }) => {
        const { form, input, cancel } = parts(await open(page, 'area', { labels: { cancel: 'Leave' } }));
        await input('summary').fill('text');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await cancel.click();
        await expect.poll(() => told(page)).toEqual(['dirty true', 'cancel platform.form']);
        await expect(input('summary')).toHaveValue('text');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('a file is one from the moment it is chosen until it is sent', async ({ page }) => {
        const { form, field, input, reset, save, status } = parts(await open(page, 'area', { which: 'upload-form', labels: { reset: 'Undo' } }));
        let arrive = () => {};
        const way = new Promise<void>((done) => { arrive = done; });
        await page.route(HUG, async (route) => {
            if ((route.request().headers()['content-type'] ?? '').startsWith('multipart/')) await way;
            await route.continue();
        });
        const file = field('avatar').locator('input[type="file"]');

        await file.setInputFiles(png);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await expect(input('avatar')).toHaveValue('');
        arrive();
        await expect(input('avatar')).toHaveValue(/^sc1\./);
        await reset.click();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await expect(input('avatar')).toHaveValue('');
        expect(await told(page)).toEqual(['dirty true', 'dirty false']);

        // Its ticket is one as well, once the way is over, and after a reset too.
        const there = async () => {
            await expect(input('avatar')).toHaveValue(/^sc1\./);
            await expect(form.locator('[data-ui-uploading]')).toHaveCount(0);
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        };
        await file.setInputFiles(png);
        await there();
        await save.click();
        await expect(status).toHaveText(/^Saved me\.png/);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await expect(input('avatar')).toHaveValue('');
        await file.setInputFiles(png);
        await there();
        await reset.click();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');

        // A field that came after the form hears of a reset after it: of the browser's own too, say by a button of the page.
        await field('avatar').evaluate((el) => { el.replaceWith(el.cloneNode(true)); });
        await file.setInputFiles(png);
        await there();
        await form.locator(':scope > form').evaluate((el: HTMLFormElement) => { el.reset(); });
        await expect(input('avatar')).toHaveValue('');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual(['dirty true', 'dirty false', 'dirty true', 'dirty false', 'dirty true', 'dirty false', 'dirty true', 'dirty false']);

        // One that was refused is none, whether or not the server has a word on the field.
        await page.route(HUG, (route) => ((route.request().headers()['content-type'] ?? '').startsWith('multipart/')
            ? route.fulfill({ status: 422, json: { reason: 'upload_type', message: 'Not a picture.' } })
            : undefined));
        await file.setInputFiles(png);
        await expect(field('avatar').locator('[data-ui-upload-status]')).toHaveText('Not a picture.');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    /**
     * tk-upload-field-put-back-later-holds-its-form: a script takes the field out and puts it back a moment later, into
     * another place of the form for one. The upload ended with it, and the form waited for that upload for ever.
     */
    test('a file field that is put back later sends its file again', async ({ page }) => {
        const { form, field, input, save, status } = parts(await open(page, 'area', { which: 'upload-form' }));
        let uploads = 0;
        await page.route(HUG, async (route) => {
            if (!(route.request().headers()['content-type'] ?? '').startsWith('multipart/')) return route.continue();
            // The first is on its way until the page gives it up.
            if (++uploads > 1) await route.continue();
        });
        await field('avatar').locator('input[type="file"]').setInputFiles(png);
        await expect.poll(() => uploads).toBe(1);

        const without = await field('avatar').evaluate(async (el) => {
            const [root, place, next] = [el.querySelector('[data-ui-upload-root]')!, el.parentNode!, el.nextSibling];
            el.remove();
            await new Promise((later) => setTimeout(later, 50));
            const uploading = root.hasAttribute('data-ui-uploading');
            place.insertBefore(el, next);

            return uploading;
        });
        expect(without, 'off the page nothing is on its way').toBe(false);

        await expect(input('avatar')).toHaveValue(/^sc1\./);
        await expect(form.locator('[data-ui-uploading]')).toHaveCount(0);
        expect(uploads).toBe(2);
        await save.click();
        await expect(status).toHaveText(/^Saved me\.png/);

        // One that was there when the field went is not sent again.
        await field('avatar').evaluate(async (el) => {
            const [place, next] = [el.parentNode!, el.nextSibling];
            el.remove();
            await new Promise((later) => setTimeout(later, 50));
            place.insertBefore(el, next);
        });
        await settled(page);
        expect(uploads).toBe(2);
    });

    test('a file field without a file holds none, also after one that was saved', async ({ page }) => {
        const { form, field, input, save } = parts(await open(page, 'area', { which: 'upload-form' }));
        const target = { instance: await instance(form) };
        let refused = false;
        await page.route(HUG, (route) => {
            if ((route.request().headers()['content-type'] ?? '').startsWith('multipart/')) {
                return refused ? route.fulfill({ status: 422, json: { reason: 'upload_type', message: 'Not a picture.' } }) : route.continue();
            }

            return (route.request().postDataJSON() as Question).semanticEvent === 'platform.form.submit'
                ? route.fulfill(patches({ op: 'dispatch', target, value: 'ui-form:accepted' }))
                : route.continue();
        });
        const file = field('avatar').locator('input[type="file"]');
        await file.setInputFiles(png);
        await expect(input('avatar')).toHaveValue(/^sc1\./);
        await save.click();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await expect(input('avatar')).toHaveValue(/^sc1\./);

        refused = true;
        await file.setInputFiles(png);
        await expect(field('avatar').locator('[data-ui-upload-status]')).toHaveText('Not a picture.');
        await expect(input('avatar')).toHaveValue('');
        await settled(page);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a form without a button to send it holds none', async ({ page }) => {
        const { form, input, save } = parts(await open(page, 'no area', { which: 'lifecycle' }));
        await save.evaluate((el) => el.remove());
        await input('newsletter_email').fill('ada@example.test');
        await page.waitForTimeout(100);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual([]);
    });

    test('a form that is gone holds none, and one put back what it held', async ({ page }) => {
        const { form, input } = parts(await open(page, 'no area'));
        const taken = await form.evaluateHandle((el) => ({ el, from: el.parentElement! }));
        const takeAndPutBack = async () => {
            await taken.evaluate(({ el }) => el.remove());
            await settled(page);
            const after = await told(page);
            await taken.evaluate(({ el, from }) => from.append(el));
            await settled(page);

            return after;
        };
        // One that holds nothing says nothing.
        expect(await takeAndPutBack()).toEqual([]);

        await input('summary').fill('text');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        expect(await takeAndPutBack()).toEqual(['dirty true', 'dirty false']);
        expect(await told(page)).toEqual(['dirty true', 'dirty false', 'dirty true']);
    });

    test('one put back still has what was saved, and knows what is on its way', async ({ page }) => {
        const { form, field, input, save, reset } = parts(await open(page, 'area', { labels: { reset: 'Undo' } }));
        const target = { instance: await instance(form) };
        const summary = { instance: await instance(field('summary')), part: 'input' };
        const taken = await form.evaluateHandle((el) => ({ el, from: el.parentElement! }));
        const takeAndPutBack = async () => {
            await taken.evaluate(({ el }) => el.remove());
            await settled(page);
            await taken.evaluate(({ el, from }) => from.append(el));
            await settled(page);
        };
        let answerNow = () => {};
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();
            await new Promise<void>((done) => { answerNow = done; });

            return patches({ op: 'setValue', target: summary, value: 'First, as it is stored' }, { op: 'dispatch', target, value: 'ui-form:accepted' });
        });
        await input('summary').fill('First');
        await save.click();
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await takeAndPutBack();
        await input('terms').check();
        answerNow();
        await expect(input('summary')).toHaveJSProperty('readOnly', false);
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('terms').uncheck();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');

        await takeAndPutBack();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('summary').fill('Second');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('summary')).toHaveValue('First, as it is stored');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('what the browser puts back into a field was typed, and is not saved', async ({ page }) => {
        const { form, input } = parts(await open(page, 'no area'));
        await input('summary').evaluate((el: HTMLTextAreaElement) => { el.value = 'typed before'; });
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow')));
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('when an accepted submit leaves the page, nothing is held already', async ({ page }) => {
        const { form, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const target = { instance: await instance(form) };
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'platform.form.submit'
            ? patches({ op: 'dispatch', target, value: 'ui-form:accepted' }, { op: 'redirect', target, value: `${PAGE}?left=1` })
            : null));
        await page.evaluate(() => window.addEventListener('beforeunload', () => {
            sessionStorage.setItem('left holding', String(document.querySelector('[data-ui-form-dirty]') !== null));
        }));
        await input('newsletter_email').fill('ada@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await save.click();
        await page.waitForURL(/left=1/);
        expect(await page.evaluate(() => sessionStorage.getItem('left holding'))).toBe('false');
    });

    for (const op of OPS) {
        test(`what the page puts into a field the server has: ${op}`, async ({ page }) => {
            const { form, field, input, save, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' }, asks: true }));
            const target = { instance: await instance(form) };
            const loaded = await written(field('newsletter_email'), 'ada@example.test', op);
            await answer(page, ({ semanticEvent }) => {
                if (semanticEvent === 'platform.form.submit') return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });

                return semanticEvent === 'test.page.click' ? patches(loaded) : null;
            });
            await input('newsletter_email').fill('Ada@Example.test');
            await save.click();
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');

            await input('newsletter_email').fill('grace@example.test');
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await page.locator('#load').click();
            await expect(input('newsletter_email')).toHaveValue('ada@example.test');
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
            await input('newsletter_email').fill('lin@example.test');
            await reset.click();
            await expect(input('newsletter_email')).toHaveValue('ada@example.test');
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        });
    }

    test('what the page writes as the text of a field the server has, and one it writes over is gone', async ({ page }) => {
        const { form, field, input, reset } = parts(await open(page, 'area', { labels: { reset: 'Undo' }, asks: true }));
        const summary = await instance(field('summary'));
        let next: Patch = { op: 'setText', target: { instance: summary, part: 'input' }, value: 'From the record' };
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'test.page.click' ? patches(next) : patches()));
        await page.locator('#load').click();
        await expect(input('summary')).toHaveValue('From the record');
        await input('terms').check();
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('terms').uncheck();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('summary').fill('Mine');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('summary')).toHaveValue('From the record');

        await input('summary').fill('Mine');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        next = { op: 'setText', target: { instance: summary }, value: 'Closed' };
        await page.locator('#load').click();
        await expect(field('summary')).toHaveText('Closed');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a field somebody is typing in keeps the text when the page draws it, and a reset gives what was drawn', async ({ page }) => {
        const { form, field, input, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' }, asks: true }));
        const loaded = await written(field('newsletter_email'), 'ada@example.test');
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'test.page.click' ? patches(loaded) : null));
        await input('newsletter_email').fill('grace@example.test');
        await page.locator('#load').dispatchEvent('click');
        await expect(input('newsletter_email')).toHaveAttribute('value', 'ada@example.test');
        await settled(page);
        await expect(input('newsletter_email')).toHaveValue('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a component the page draws again by itself is no change of its fields', async ({ page }) => {
        const { form, field, input } = parts(await open(page, 'no area', { which: 'lifecycle' }));
        await input('newsletter_email').fill('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('newsletter_email').blur();
        // As an island does with what its feed sends.
        await drawnAgain(page, (await written(field('newsletter_email'), 'ada@example.test')).value!);
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a part the page draws again as soon as it hears of a change is one change more', async ({ page }) => {
        const { form, field, input, save, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' }, asks: true }));
        const target = { instance: await instance(form) };
        const loaded = await written(field('newsletter_email'), 'lin@example.test');
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'platform.form.submit' ? patches({ op: 'dispatch', target, value: 'ui-form:accepted' })
            : semanticEvent === 'test.page.click' ? patches(loaded) : patches()));
        // The record it saved, as the server has it now.
        await drawnAgain(page, (await written(field('newsletter_email'), 'ada@example.test')).value!, 'ui-form:accepted');
        await input('newsletter_email').fill('Ada@Example.test');
        await save.click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await settled(page);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('newsletter_email').fill('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');

        // Another part of the page, when a record is put into the form.
        await drawnAgain(page, await page.locator('#load').evaluate((el) => el.outerHTML), 'semitexa:ui-patch:applied');
        await page.locator('#load').click();
        await expect(input('newsletter_email')).toHaveValue('lin@example.test');
        await settled(page);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('newsletter_email').fill('grace@example.test');
        await reset.click();
        await expect(input('newsletter_email')).toHaveValue('lin@example.test');
    });

    for (const [outcome, way] of ['ui-form:rejected', 'ui-form:invalid', 'ui-form:accepted'].flatMap((outcome) => WAYS.map((way) => [outcome, way] as const))) {
        test(`a form the page itself saves holds nothing, whatever became of its own submit: ${outcome} ${way}`, async ({ page }) => {
            const { form, input, save } = parts(await open(page, 'area', { which: 'lifecycle', asks: true }));
            const target = { instance: await instance(form) };
            await answer(page, ({ semanticEvent }) => patches(...({
                'platform.form.submit': [{ op: 'dispatch', target, value: outcome }],
                'test.page.click': [{ op: 'dispatch', target, value: 'ui-form:accepted' }],
            }[semanticEvent] ?? [])), way);
            await input('newsletter_email').fill('ada@example.test');
            await save.click();
            await expect(input('newsletter_email')).toBeEditable();
            await input('newsletter_email').fill('grace@example.test');
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await page.locator('#load').click();
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        });
    }

    for (const [way, op] of [['on the page\'s stream', 'morph'], ...OPS.map((op) => ['in the answer itself', op])] as [(typeof WAYS)[number], (typeof OPS)[number]][]) {
        test(`what the server writes in answer to the form itself was typed, and is saved when the submit is: ${op} ${way}`, async ({ page }) => {
            const { form, field, input, save, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' } }));
            const target = { instance: await instance(form) };
            const ada = await written(field('newsletter_email'), 'ada@example.test', op);
            const grace = await written(field('newsletter_email'), 'grace@example.test', op);
            let toChange = [ada];
            let outcome = 'ui-form:rejected';
            await answer(page, ({ semanticEvent }) => (semanticEvent === 'platform.form.submit' ? patches(grace, { op: 'dispatch', target, value: outcome }) : patches(...toChange)), way);

            // Looked at, and written as the server would have it.
            await input('newsletter_email').fill('Ada@Example.test');
            await input('newsletter_email').blur();
            await expect(input('newsletter_email')).toHaveValue('ada@example.test');
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await reset.click();
            await expect(input('newsletter_email')).toHaveValue('');
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');

            // Refused.
            toChange = [];
            await input('newsletter_email').fill('Grace@Example.test');
            await save.click();
            await expect(input('newsletter_email')).toHaveValue('grace@example.test');
            await settled(page);
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');

            // Accepted, it is saved as the server writes it.
            outcome = 'ui-form:accepted';
            await input('newsletter_email').fill('GRACE@example.test');
            await save.click();
            await expect(input('newsletter_email')).toHaveValue('grace@example.test');
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
            await input('newsletter_email').fill('lin@example.test');
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await reset.click();
            await expect(input('newsletter_email')).toHaveValue('grace@example.test');

            // Sent by Enter a field drawn again keeps the focus, and what was typed.
            await input('newsletter_email').fill('Grace@Example.test');
            await expect(form).toHaveAttribute('data-ui-form-dirty', '');
            await input('newsletter_email').press('Enter');
            await expect(form).not.toHaveAttribute('data-ui-form-dirty');
            await expect(input('newsletter_email')).toHaveValue(op === 'morph' ? 'Grace@Example.test' : 'grace@example.test');
            expect(await told(page)).toEqual(['dirty true', 'dirty false', 'dirty true', 'dirty false', 'dirty true', 'dirty false', 'dirty true', 'dirty false']);
        });
    }

    test('a field left while the submit is on its way was sent, and is saved as the server writes it', async ({ page }) => {
        const { form, field, input } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const target = { instance: await instance(form) };
        const ada = await written(field('newsletter_email'), 'ada@example.test');
        let answerNow = () => {};
        const slow = new Promise<void>((done) => { answerNow = done; });
        let submits = 0;
        await answer(page, async ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();
            submits++;
            await slow;

            return patches(ada, { op: 'dispatch', target, value: 'ui-form:accepted' });
        });
        // By a key of the window, say: the browser tells of the change when the field is left.
        await input('newsletter_email').pressSequentially('Ada@Example.test');
        await form.locator(':scope > form').evaluate((el: HTMLFormElement) => el.requestSubmit());
        await expect.poll(() => submits).toBe(1);
        await input('newsletter_email').blur();
        answerNow();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await settled(page);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('of several fields only the one the page writes has what the server has, and one taken away has nothing', async ({ page }) => {
        const { form, field, input, save } = parts(await open(page, 'area', { asks: true }));
        const target = { instance: await instance(form) };
        let next = await written(field('summary'), 'Corrected');
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent === 'platform.form.submit') return patches({ op: 'dispatch', target, value: 'ui-form:accepted' });

            return semanticEvent === 'test.page.click' ? patches(next) : null;
        });
        // The box is saved as ticked; a click on it asks nobody.
        await input('terms').evaluate((el: HTMLInputElement) => { el.checked = true; });
        await save.click();
        await expect(form).not.toHaveAttribute('aria-busy');
        await input('summary').fill('Second');
        await input('category').selectOption('news');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await page.locator('#load').click();
        await expect(input('summary')).toHaveValue('Corrected');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('category').selectOption('');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');

        next = { op: 'remove', target: next.target };
        await input('summary').fill('Third');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await page.locator('#load').click();
        await expect(field('summary')).toHaveCount(0);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        expect(await told(page)).toEqual(['dirty true', 'dirty false', 'dirty true', 'dirty false']);
    });

    test('a field that comes later has what it is drawn with', async ({ page }) => {
        const { form, field, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const more = await form.evaluate((el): Patch => {
            const copy = el.cloneNode(true) as Element;
            const email = copy.querySelector('[data-ui-field-name="newsletter_email"]')!;
            const note = email.cloneNode(true) as Element;
            note.setAttribute('data-ui-field-name', 'note');
            note.setAttribute('data-ui-component-instance-id', 'uic_note');
            note.querySelectorAll('[id]').forEach((part) => part.removeAttribute('id'));
            note.querySelector('[data-ui-part="input"]')!.setAttribute('value', 'For a week');
            email.querySelector('[data-ui-part="input"]')!.setAttribute('value', 'ada@example.test');
            email.after(note);

            return { op: 'morph', target: { instance: el.getAttribute('data-ui-component-instance-id')! }, value: copy.outerHTML };
        });
        await answer(page, ({ semanticEvent }) => patches(...(semanticEvent === 'platform.form.submit' ? [more] : [])));
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect(input('note')).toHaveValue('For a week');
        await settled(page);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await input('newsletter_email').fill('');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
        await input('note').fill('For a month');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('a form left open for long keeps its buttons and what it had saved', async ({ page }) => {
        const { form, input, field, save, reset, status } = parts(await open(page, 'area', { labels: { reset: 'Undo', cancel: 'Leave' } }));
        await input('summary').fill('First');
        await input('category').selectOption('guides');
        await field('tags').getByLabel('UI').check();
        await input('terms').check();
        await save.click();
        await expect(form).toHaveAttribute('ui-state', 'valid');
        const saved = await values(form);

        // The server refuses what a page signed long ago; the form's events are signed again and the submit goes once more.
        const sent = await expired(page, 'platform.form.submit');
        await input('summary').fill('');
        await save.click();
        await expect.poll(() => sent.filter((name) => name !== 'platform.field.change')).toEqual(['platform.form.submit', 'platform.form.refresh', 'platform.form.submit']);
        await expect(save).toBeEnabled();
        await expect(status).toHaveText('1 field needs attention.');
        await expect(form.locator('[data-ui-form-submit-row] button')).toHaveText(['Undo', 'Leave', 'Validate form']);
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        expect(await values(form)).toEqual(saved);
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a field drawn again because the page was open for long keeps what was typed, and what the server has', async ({ page }) => {
        const { form, field, input, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' }, asks: true }));
        // Its first draw, which is what comes again, is older than this.
        const loaded = await written(field('newsletter_email'), 'ada@example.test');
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'test.page.click' ? patches(loaded) : null));
        await page.locator('#load').click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await page.unroute(HUG);

        const sent = await expired(page, 'platform.field.change');
        await input('newsletter_email').fill('grace@example.test');
        await input('newsletter_email').blur();
        await expect.poll(() => sent).toEqual(['platform.field.change', 'platform.field.refresh', 'platform.field.change']);
        await expect(parts(page.locator('#around')).said('newsletter_email')).toHaveText('Looks good.');
        await expect(input('newsletter_email')).toHaveValue('grace@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
        await reset.click();
        await expect(input('newsletter_email')).toHaveValue('ada@example.test');
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('a form the server draws again gets the area\'s buttons back', async ({ page }) => {
        const { form, input, save, reset, cancel } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo', cancel: 'Leave' } }));
        await expect(reset).toBeVisible();
        const drawn = await form.evaluate((el) => {
            const copy = el.cloneNode(true) as Element;
            copy.querySelectorAll('[data-ui-form-button]').forEach((button) => button.remove());
            copy.setAttribute('data-drawn', 'again');

            return { target: { instance: el.getAttribute('data-ui-component-instance-id')! }, value: copy.outerHTML };
        });
        await answer(page, ({ semanticEvent }) => (semanticEvent === 'platform.form.submit' ? patches({ op: 'morph', ...drawn }) : null));
        await input('newsletter_email').fill('ada@example.test');
        await save.click();
        await expect(form).toHaveAttribute('data-drawn', 'again');
        await expect(form.locator('[data-ui-form-submit-row] button')).toHaveText(['Undo', 'Leave', 'Subscribe']);
        await expect(cancel).toBeVisible();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    // What a stream brought before it failed comes in the answer as well.
    const both = 'on a stream that failed and in the answer itself';
    for (const way of [...WAYS, both]) {
        test(`a verdict a reset overtook is not shown, ${way}`, async ({ page }) => {
            const { form, field, input, said, status, reset } = parts(await open(page, 'area', { which: 'lifecycle', labels: { reset: 'Undo' } }));
            const first = await status.textContent();
            const target = { instance: await instance(field('newsletter_email')) };
            const heard = await page.evaluateHandle(({ streamed, asker }) => {
                const verdicts: string[] = [];
                document.addEventListener(streamed ? 'semitexa:ui-sse:message' : 'semitexa:ui-event:dispatched', (ev) => {
                    const { message, captured } = (ev as CustomEvent).detail;
                    if ((message?.componentInstanceId ?? captured?.instanceId) === asker) verdicts.push(message?.patch.value ?? 'answered');
                });

                return verdicts;
            }, { streamed: way !== WAYS[1], asker: target.instance });
            let answerNow = () => {};
            const slow = new Promise<void>((done) => { answerNow = done; });
            let asked = 0;
            await answer(page, async ({ semanticEvent }) => {
                if (semanticEvent !== 'platform.field.change') return null;
                if (++asked === 1) await slow;
                if (way === WAYS[0]) return null;
                const verdict = patches({ op: 'setText', target: { ...target, name: 'validation-message' }, value: 'Too short.' });
                Object.assign(verdict.json, { debug: { validation: { state: 'invalid', message: 'Too short.' } } });

                return { ...verdict, failed: 1 };
            }, way === both ? WAYS[0] : WAYS[1]);

            // Leaving the field by pressing the button asks for the verdict.
            await input('newsletter_email').fill('ab');
            await reset.click();
            await expect.poll(() => asked).toBe(1);
            await expect(input('newsletter_email')).toHaveValue('');
            answerNow();
            await expect.poll(() => heard.evaluate((verdicts) => verdicts.length)).toBeGreaterThanOrEqual(way === WAYS[0] ? 3 : 1);
            await expect(said('newsletter_email')).toHaveText('');
            await expect(input('newsletter_email')).not.toHaveAttribute('aria-invalid');
            await expect(status).toHaveText(first!);
            await expect(form).not.toHaveAttribute('ui-state');

            // The next one is about what the field holds.
            await input('newsletter_email').fill('cd');
            await input('newsletter_email').blur();
            await expect(said('newsletter_email')).not.toHaveText('');
            await expect(form).toHaveAttribute('ui-state', 'invalid');
        });
    }
});

test.describe('platform.form is held until all of its answer is here', () => {
    test.use({ viewport: { width: 900, height: 900 } });

    /** Has the page tell whether the form is held, and which of `also` are of use, when a submit is answered, 1 s and 2 s later, and after each patch. */
    const watched = (form: Locator, also: Record<string, string> = {}) => form.evaluate((root, also) => {
        const { told } = window as unknown as { told: string[] };
        const says = (when: string) => {
            const held = [root.getAttribute('aria-busy') === 'true', root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled].map((yes) => (yes ? 'held' : 'free'));
            const usable = Object.keys(also).filter((name) => !root.querySelector(also[name])!.matches(':disabled, textarea:read-only'));
            told.push(`${when}: ${[[...new Set(held)].join(' and '), ...usable].join(', ')}`);
        };
        for (const [name, what] of [['dispatched', 'answered'], ['failed', 'refused']]) {
            document.addEventListener(`semitexa:ui-event:${name}`, (ev) => {
                if ((ev as CustomEvent<{ captured: { event?: string } }>).detail.captured.event !== 'submit') return;
                says(what);
                for (const ms of [1000, 2000]) setTimeout(() => says(`${ms} ms later`), ms);
            });
        }
        // Once all is done that the patch brings with it.
        document.addEventListener('semitexa:ui-patch:applied', (ev) => queueMicrotask(() => says((ev as CustomEvent<{ patch: { op: string } }>).detail.patch.op)));
    }, also);
    const but = async (page: Page, what: RegExp) => (await told(page)).filter((line) => !what.test(line));
    /** One button is of use only while the form is on its way, another one not then. */
    const withButtons = (form: Locator) => form.locator('[data-ui-form-fields]').evaluate((el) => {
        el.insertAdjacentHTML('beforeend', '<button type="button" id="stop" disabled ui-loading="removeAttribute(disabled)">Stop</button><button type="button" id="copy" ui-loading="addAttribute(disabled)">Copy</button>');
    });
    const PRESSED = { stop: '#stop', copy: '#copy', category: 'select[name="category"]', channels: 'select[name="channels[]"]', summary: 'textarea[name="summary"]' };

    test('saved again as soon as it takes that, it is saved again, and what is typed after that stays', async ({ page }) => {
        // The server's own answers. It empties the form once it has accepted what is in it.
        const { form, input } = parts(await open(page, 'area', { which: 'lifecycle' }));
        await form.evaluate(async (root) => {
            const { told } = window as unknown as { told: string[] };
            for (const what of ['submit', 'accepted', 'rejected', 'invalid']) root.addEventListener(`ui-form:${what}`, () => told.push(what));
            const field = root.querySelector<HTMLInputElement>('input[name="newsletter_email"]')!;
            const until = async (held: boolean) => { while (field.readOnly !== held) await new Promise((done) => { setTimeout(done); }); };
            const type = (text: string) => {
                field.value = text;
                field.dispatchEvent(new Event('input', { bubbles: true }));
            };
            // As fast as only a script is, unless the stream comes from far away.
            for (const text of ['ada@example.test', 'lin@example.test']) {
                type(text);
                root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
                await until(true);
                await until(false);
            }
            type('bea@example.test');
        });
        await page.waitForTimeout(500);
        expect(await but(page, /dirty/)).toEqual(['submit', 'accepted', 'submit', 'accepted']);
        await expect(input('newsletter_email')).toHaveValue('bea@example.test');
        await expect(form).toHaveAttribute('data-ui-form-dirty', '');
    });

    test('the page\'s stream has the rest, and it is sent no second time meanwhile', async ({ page }) => {
        const { form, input, status, save } = parts(await open(page, 'area'));
        const target = { instance: await instance(form) };
        let come = () => {};
        const slow = new Promise<void>((done) => { come = done; });
        let submits = 0;
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();
            submits++;

            return { ...patches({ op: 'setText', target: { ...target, name: 'form-status' }, value: 'Kept' }, { op: 'dispatch', target, value: 'ui-form:accepted' }), slow };
        }, 'on the page\'s stream');
        await input('category').selectOption('news');
        await watched(form);
        await save.click();
        await expect.poll(async () => (await told(page)).at(-1)).toBe('answered: held');
        await expect(input('category')).toBeDisabled();
        await expect(input('summary')).toHaveJSProperty('readOnly', true);
        await form.locator(':scope > form').evaluate((el: HTMLFormElement) => el.requestSubmit());
        come();
        await expect(status).toHaveText('Kept');
        await expect(form).not.toHaveAttribute('aria-busy');
        await expect(input('category')).toBeEnabled();
        await expect(input('summary')).toHaveJSProperty('readOnly', false);
        expect(submits).toBe(1);
        // A list to pick from is one of the values that were taken, though it takes no pick by then.
        expect(await but(page, /later/)).toEqual(['dirty true', 'answered: held', 'setText: held', 'dirty false', 'dispatch: free']);
    });

    /** tk-form-hold-and-other-locks-forget-each-other: the button was given back as it was found, which was held. */
    for (const [what, first] of [['is ready after the answer', 'answer'], ['is ready before the answer', 'picture']] as const) {
        test(`a picture picked while the form is on its way that ${what} leaves it of use`, async ({ page }) => {
            const { form, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
            let [answerNow, readNow] = [() => {}, () => {}];
            const after = new Promise<void>((done) => { answerNow = done; });
            const read = new Promise<void>((done) => { readNow = done; });
            await page.exposeFunction('read', () => read);
            await form.locator('[data-ui-form-fields]').evaluate((el) => {
                // The picture is read through an image of its own (image-shrink.js), which has not loaded until then.
                window.Image = class extends window.Image {
                    set src(url: string) { void (window as unknown as { read(): Promise<void> }).read().then(() => { super.src = url; }); }
                };
                el.insertAdjacentHTML('beforeend', '<input type="file" id="photo" accept="image/*" ui-behavior="photo-shrink"><button id="off" disabled>Off</button>');
            });
            await answer(page, ({ semanticEvent }) => (semanticEvent === 'platform.form.submit' ? { ...patches(), after } : patches()), 'on the page\'s stream');
            await input('newsletter_email').fill('ada@example.test');
            await save.click();
            await expect(form).toHaveAttribute('aria-busy', 'true');
            // As large as a photo, so that it is read at all.
            await form.locator('#photo').setInputFiles({ ...png, buffer: Buffer.concat([png.buffer, Buffer.alloc(2 * 1024 * 1024)]) });
            await expect(form.locator('#off'), 'held for the picture too').toHaveAttribute('aria-busy', 'true');

            if (first === 'answer') {
                answerNow();
                await expect(form).not.toHaveAttribute('aria-busy');
                await expect(save, 'the picture is not ready').toBeDisabled();
                readNow();
            } else {
                readNow();
                await expect(form.locator('#off')).not.toHaveAttribute('aria-busy');
                await expect(save, 'the answer is not here').toBeDisabled();
                answerNow();
            }
            await expect(save).toBeEnabled();
            await expect(form.locator('#off'), 'the page\'s own').toBeDisabled();
        });
    }

    test('a stream that does not bring the rest holds it for no longer than two seconds', async ({ page }) => {
        const { form, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
        const target = { instance: await instance(form) };
        await answer(page, () => ({ ...patches({ op: 'dispatch', target, value: 'ui-form:accepted' }), late: new Promise(() => {}) }), 'on the page\'s stream');
        await input('newsletter_email').fill('ada@example.test');
        await watched(form);
        await save.click();
        await expect.poll(() => but(page, /dirty/)).toEqual(['answered: held', '1000 ms later: held', '2000 ms later: free']);
        await expect(input('newsletter_email')).toBeEditable();
    });

    const never = new Promise<void>(() => {});
    for (const [what, said, first] of [
        ['has its patches with it', { late: never, failed: 1 }, 'answered: free'],
        ['announces none', { json: { kind: 'patch', patches: [], debug: {}, dispatchId: 'uid_test' } }, 'answered: free'],
        ['says nothing of patches', { late: never, status: 500 }, 'refused: free'],
        ['is not the server\'s', { late: never, status: 502 }, 'refused: free'],
    ] as [string, Partial<Answer>, string][]) {
        test(`an answer that ${what} is all there is`, async ({ page }) => {
            const { form, input, save } = parts(await open(page, 'area', { which: 'lifecycle' }));
            const target = { instance: await instance(form) };
            await answer(page, () => ({ ...patches({ op: 'dispatch', target, value: 'ui-form:accepted' }), ...said }), 'on the page\'s stream');
            await input('newsletter_email').fill('ada@example.test');
            await watched(form);
            await save.click();
            await expect.poll(async () => (await but(page, /dirty/))[0]).toBe(first);
            await expect(input('newsletter_email')).toBeEditable();
        });
    }

    test('what the rest of an answer draws is drawn on the form as it is without that, and stays', async ({ page }) => {
        const { form, field, input } = parts(await open(page, 'area'));
        const target = { instance: await instance(form) };
        const summary = { instance: await instance(field('summary')), part: 'input' };
        await withButtons(form);
        const drawn = await form.evaluate((el) => {
            const copy = el.cloneNode(true) as Element;
            for (const off of ['select[name="category"]', '#copy']) copy.querySelector(off)!.setAttribute('disabled', '');
            copy.querySelector('textarea[name="summary"]')!.textContent = 'Kept';
            copy.querySelector('[data-ui-form-fields]')!.insertAdjacentHTML('beforeend', '<i id="wait" ui-loading="delay(9000)|show">Wait</i>');

            return copy.outerHTML;
        });
        await answer(page, () => patches(
            { op: 'setValue', target: summary, value: 'Kept' },
            { op: 'morph', target, value: drawn },
            { op: 'focus', target: summary },
            { op: 'focus', target: { ...target, part: 'form' } },
            { op: 'setValue', target: summary, value: 'Kept' },
            { op: 'dispatch', target, value: 'ui-form:accepted' },
        ), 'on the page\'s stream');
        await watched(form, PRESSED);
        await form.evaluate((root) => {
            const { SemitexaUi } = window as unknown as { SemitexaUi: { morph(from: Element, to: Element): void } };
            // The answer puts the focus into a text, and then into a list to pick from.
            root.querySelector<HTMLElement>('[data-ui-part="form"]')!.focus = () => root.querySelector<HTMLElement>('select[name="channels[]"]')!.focus();
            // The page draws something of its own as soon as the form is about to be drawn.
            document.addEventListener('semitexa:ui-update:before', (ev) => {
                const own = document.querySelector('#stop')!;
                if ((ev as CustomEvent<{ patch?: { op: string } }>).detail.patch?.op === 'morph') SemitexaUi.morph(own, own.cloneNode(true) as Element);
            });
        });
        await form.locator('button[type="submit"]').click();
        await expect.poll(() => but(page, /later|dirty/)).toEqual(['answered: held', 'setValue: held', 'morph: held', 'focus: held', 'focus: held, channels', 'setValue: held, channels', 'dispatch: free, channels, summary']);
        await expect(input('channels')).toBeFocused();
        await expect(input('summary')).toHaveValue('Kept');
        await expect(input('summary')).toBeEditable();
        await expect(form.locator('#wait')).toBeHidden();
        await expect(form).not.toHaveAttribute('data-ui-form-dirty');
    });

    test('what an answer disables and enables again is held as the rest are', async ({ page }) => {
        const { form, field, input } = parts(await open(page, 'area'));
        const target = { instance: await instance(form) };
        const summary = await instance(field('summary'));
        const [on, off] = await form.evaluate((el) => {
            const copy = el.cloneNode(true) as Element;
            const enabled = copy.outerHTML;
            copy.querySelector('select[name="category"]')!.setAttribute('disabled', '');
            copy.querySelector('textarea[name="summary"]')!.setAttribute('readonly', '');

            return [enabled, copy.outerHTML];
        });
        await answer(page, () => patches(
            { op: 'morph', target, value: off },
            { op: 'setValue', target: { instance: summary, part: 'input' }, value: 'Kept' },
            { op: 'morph', target, value: on },
            { op: 'dispatch', target, value: 'ui-form:accepted' },
        ), 'on the page\'s stream');
        await watched(form, { category: PRESSED.category, channels: PRESSED.channels, summary: PRESSED.summary });
        await form.locator('button[type="submit"]').click();
        await expect.poll(() => but(page, /later|dirty/)).toEqual(['answered: held', 'morph: held', 'setValue: held', 'morph: held', 'dispatch: free, category, channels, summary']);
        await expect(input('category')).toBeEnabled();
        await expect(input('summary')).toBeEditable();
    });

    /** tk-form-hold-and-other-locks-forget-each-other: with another holder left, what was drawn passed for a lock of the form. */
    test('what an answer disables under the lock of another script is disabled when both have let go', async ({ page }) => {
        const { form, input, save } = parts(await open(page, 'area'));
        const target = { instance: await instance(form) };
        const drawn = await form.evaluate((el) => {
            const copy = el.cloneNode(true) as Element;
            copy.querySelector('select[name="category"]')!.setAttribute('disabled', '');

            return copy.outerHTML;
        });
        const another = (what: 'lock' | 'unlock') => form.evaluate((root, what) => {
            const { core } = (window as unknown as { SemitexaUi: { core: Record<string, (el: Element, prop: string, by: unknown) => void> } }).SemitexaUi;
            for (const name of ['category', 'channels[]']) core[what](root.querySelector(`select[name="${name}"]`)!, 'disabled', document);
        }, what);
        await another('lock');
        await answer(page, () => patches({ op: 'morph', target, value: drawn }, { op: 'dispatch', target, value: 'ui-form:accepted' }), 'on the page\'s stream');
        await watched(form);
        await save.click();
        await expect.poll(() => but(page, /later|dirty/)).toEqual(['answered: held', 'morph: held', 'dispatch: free']);
        await expect(input('category')).toBeDisabled();
        await expect(input('channels')).toBeDisabled();

        await another('unlock');
        await expect(input('channels')).toBeEnabled();
        await expect(input('category'), 'the server\'s own').toBeDisabled();
    });

    test('a patch that comes before the answer leaves it held, and what is of use meanwhile of use', async ({ page }) => {
        const { form, field, input } = parts(await open(page, 'area'));
        const summary = { instance: await instance(field('summary')), part: 'input' };
        const terms = { instance: await instance(field('terms')), name: 'validation-message' };
        await withButtons(form);
        let answerNow = () => {};
        const after = new Promise<void>((done) => { answerNow = done; });
        let submitted = false;
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches({ op: 'setText', target: terms, value: 'Read' });
            submitted = true;

            return { ...patches({ op: 'setValue', target: summary, value: 'Kept' }), after };
        }, 'on the page\'s stream');
        await watched(form, PRESSED);
        expect(await form.evaluate((root) => {
            const { SemitexaUi } = window as unknown as { SemitexaUi: { morph(from: Element, to: Element): void } };
            const [button, own] = ['button[type="submit"]', '#stop'].map((what) => root.querySelector<HTMLButtonElement>(what)!);
            button.focus();
            button.click();
            // The page draws something at once, while the button still has the focus of the press: newer Chromium
            // leaves it there until the next frame. That is not a focus the server has put there.
            SemitexaUi.morph(own, own.cloneNode(true) as Element);

            return button.disabled;
        })).toBe(true);
        await expect.poll(() => submitted).toBe(true);
        // Another answer opens the stream, and that brings what is there of the first.
        await input('terms').check();
        await expect.poll(() => but(page, /dirty/)).toEqual(['setValue: held, stop', 'setText: held, stop']);
        answerNow();
        await expect.poll(async () => (await but(page, /dirty/)).slice(2)).toEqual(['answered: free, copy, category, channels, summary']);
    });

    test('a field that is only looked at is held by nothing', async ({ page }) => {
        const { field, input } = parts(await open(page, 'area'));
        const said = { instance: await instance(field('category')), name: 'validation-message' };
        let answerNow = () => {};
        const after = new Promise<void>((done) => { answerNow = done; });
        await answer(page, () => ({ ...patches({ op: 'setText', target: said, value: 'Read' }), late: never, after }), 'on the page\'s stream');
        const answered = page.evaluate(() => new Promise<string>((done) => {
            document.addEventListener('semitexa:ui-event:dispatched', () => {
                const list = document.querySelector<HTMLSelectElement>('#around select[name="category"]')!;
                done(`${list.disabled ? 'held' : 'free'}, ${list.closest('[aria-busy]') ? 'busy' : 'not busy'}`);
            }, { once: true });
        }));
        await input('category').selectOption('news');
        await expect(field('category')).toHaveAttribute('aria-busy', 'true');
        await expect(input('category')).toBeEnabled();
        answerNow();
        expect(await answered).toBe('free, not busy');
    });

    for (const [when, drawn] of [['', false], [', also when it is drawn right after that', true]] as [string, boolean][]) test(`a form sent as soon as another one is accepted is held for all of its own answer${when}`, async ({ page }) => {
        const area = await open(page, 'section beside');
        const { form, field, save } = parts(area);
        const second = area.locator('#section [data-ui-component="platform.form"]').filter({ has: page.locator('input[name="newsletter_email"]') });
        const [one, two] = [{ instance: await instance(form) }, { instance: await instance(second) }];
        const summary = { instance: await instance(field('summary')), part: 'input' };
        const taken = (target: Patch['target']): Patch => ({ op: 'dispatch', target, value: 'ui-form:accepted' });
        let answerNow = () => {};
        const after = new Promise<void>((done) => { answerNow = done; });
        let submits = 0;
        await answer(page, ({ semanticEvent }) => {
            if (semanticEvent !== 'platform.form.submit') return patches();

            return ++submits === 1
                ? patches(taken(one), { op: 'setValue', target: summary, value: 'Kept' })
                : { ...patches({ op: 'setText', target: { ...two, name: 'form-status' }, value: 'Kept' }, taken(two)), after };
        }, 'on the page\'s stream');
        await second.locator('input[name="newsletter_email"]').fill('ada@example.test');
        await watched(second);
        await second.evaluate((next, { of, drawn }) => {
            const { SemitexaUi } = window as unknown as { SemitexaUi: { morph(from: Element, to: Element): void } };
            const first = document.querySelector(`[data-ui-component-instance-id="${of}"]`)!;
            first.addEventListener('ui-form:accepted', () => {
                const asItIs = next.cloneNode(true) as Element;
                next.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
                if (drawn) SemitexaUi.morph(next, asItIs);
            });
        }, { of: one.instance, drawn });
        await save.click();
        await expect.poll(() => but(page, /later|dirty/)).toEqual(['answered: free', 'dispatch: held', 'setValue: held']);
        answerNow();
        await expect.poll(async () => (await but(page, /later|dirty/)).slice(3)).toEqual(['answered: held', 'setText: held', 'dispatch: free']);
    });
});
