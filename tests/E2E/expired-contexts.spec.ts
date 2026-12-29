import { expect, type Locator, type Page, test } from '@playwright/test';

/**
 * A page left open for longer than its event contexts live (five minutes): the next action is
 * refused, the component gives in the token on its root and the action goes once more. A form, a
 * table and the command palette are more than their props: drawn again they came back empty, so
 * their events are signed again and nothing in them is touched. A field is drawn again, and keeps
 * what was typed or uploaded.
 *
 * The clock is the only thing pretended here: every context the page was drawn with is answered as
 * the server answers an expired one, and all that comes after is real.
 */
const FORMS = '/ui-playground/components/form';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
const EXPIRED = { error: 'validation', message: 'Validation failed.', context: { errors: { signedContext: ['Signed context expired.'] } } };

type Sent = { semanticEvent: string; expired: boolean; payload: Record<string, any> };

/** Five minutes pass: from here on the contexts now on the page are expired. Gives what is sent. */
async function fiveMinutesLater(page: Page): Promise<Sent[]> {
    // Signed again within the same second a context is the same text, and no news to the page.
    await page.waitForTimeout(1100);
    const old = new Set(await page.locator('script[data-ui-event-manifest]').evaluateAll((all) => all.flatMap((script) => JSON.parse(script.textContent ?? '{}').events.map((event: { ctx: string }) => event.ctx))));
    expect(old.size).toBeGreaterThan(0);
    const sent: Sent[] = [];
    await page.route('**/__semitexa_hug', (route) => {
        const file = (route.request().headers()['content-type'] ?? '').startsWith('multipart/');
        const body = file || route.request().method() !== 'POST' ? null : route.request().postDataJSON();
        if (typeof body?.semanticEvent !== 'string') return route.continue();
        const expired = old.has(body.signedContext);
        sent.push({ semanticEvent: body.semanticEvent, expired, payload: body.payload });
        return expired ? route.fulfill({ status: 422, json: EXPIRED }) : route.continue();
    });
    return sent;
}

const events = (sent: Sent[]) => sent.map(({ semanticEvent, expired }) => semanticEvent + (expired ? ' expired' : ''));
const part = (root: Locator, name: string) => root.locator(`[data-ui-field-name="${name}"]`);

test('a form is sent with everything typed in it, and its fields stay', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const form = page.locator('[data-test="controls"]');
    const names = await form.locator('[data-ui-field-name]').evaluateAll((all) => all.map((field) => field.getAttribute('data-ui-field-name')));
    expect(names).toContain('summary');
    await part(form, 'summary').locator('textarea').fill('Five minutes of typing');
    await part(form, 'category').locator('select').selectOption('guides');
    await part(form, 'tags').locator('input[value="ui"]').check();
    await part(form, 'terms').locator('input[type="checkbox"]').check();
    await expect(part(form, 'terms').locator('[data-ui-patch-target="validation-message"]')).not.toHaveText('');
    const sent = await fiveMinutesLater(page);

    await form.locator('button[type="submit"]').click();
    await expect(form.locator('[data-ui-patch-target="form-status"]')).toHaveText('Demo action accepted. No data was persisted.');

    expect(events(sent)).toEqual(['platform.form.submit expired', 'platform.form.refresh', 'platform.form.submit']);
    expect(sent[2].payload.form.values).toMatchObject({ summary: 'Five minutes of typing', category: 'guides', tags: ['ui'], terms: true });
    expect(await form.locator('[data-ui-field-name]').evaluateAll((all) => all.map((field) => field.getAttribute('data-ui-field-name')))).toEqual(names);
    await expect(part(form, 'summary').locator('textarea')).toHaveValue('Five minutes of typing');
});

test('an uploaded file is still there after its field is drawn again, and is sent with the form', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const form = page.locator('[data-test="upload-form"]');
    const field = part(form, 'avatar');
    const signed = await field.locator('input[type="file"]').getAttribute('data-ui-upload');
    const sent = await fiveMinutesLater(page);

    // Chosen after five minutes: the file is taken, and its field's change is what expired.
    await field.locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
    await expect(field.locator('[data-ui-patch-target="validation-message"]')).toHaveText('Looks good.');
    expect(events(sent)).toEqual(['platform.field.change expired', 'platform.field.refresh', 'platform.field.change']);
    await expect(field.locator('[data-ui-part="input"]')).toHaveValue(/^sc1\./);
    await expect(field.locator('[data-ui-upload-status]')).toHaveText('me.png');
    await expect(field.locator('[data-ui-uploading]')).toHaveCount(0);
    const fresh = await field.locator('input[type="file"]').getAttribute('data-ui-upload');
    expect(fresh).toMatch(/^sc1\./);
    expect(fresh, 'the next file goes with a fresh context').not.toBe(signed);

    await form.locator('button[type="submit"]').click();
    await expect(form.locator('[data-ui-patch-target="form-status"]')).toHaveText(`Saved me.png (${PNG.length} bytes, image/png, stored as .png).`);
});

/** What the component's template has in the place of its upload by now: another field. The drawing comes over the page's stream. */
const drawnAs = (page: Page, is: string, name: string) => page.evaluate((now) => {
    const html = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
    Object.defineProperty(HTMLTemplateElement.prototype, 'innerHTML', { ...html, set(value: string) {
        html.set!.call(this, value);
        const root = (this as HTMLTemplateElement).content.querySelector('[data-ui-upload-root]');
        root?.setAttribute('data-ui-upload-root', now.is);
        root?.querySelector('[data-ui-part="input"]')?.setAttribute('name', now.name);
    } });
}, { is, name });

for (const { what, was, is, name, kept } of [
    { what: 'the same field, of an instance made anew at every drawing', was: 'uci_00000000000000aa', is: 'uci_00000000000000bb', name: 'avatar', kept: true },
    { what: 'a field of another component', was: 'uci_photo_of_ann', is: 'uci_photo_of_bob', name: 'avatar', kept: false },
    { what: 'a field of another name', was: 'uci_00000000000000aa', is: 'uci_00000000000000bb', name: 'cover', kept: false },
]) {
    test(`${what} is drawn where a file was chosen: the file ${kept ? 'stays' : 'is not its own'}`, async ({ page }) => {
        await page.goto(FORMS, { waitUntil: 'networkidle' });
        const field = part(page.locator('[data-test="upload-form"]'), 'avatar');
        await field.locator('[data-ui-upload-root]').evaluate((root, id) => root.setAttribute('data-ui-upload-root', id), was);
        await drawnAs(page, is, name);
        const sent = await fiveMinutesLater(page);

        await field.locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
        await expect.poll(() => events(sent)).toContain('platform.field.change');

        await expect(field.locator('[data-ui-upload-root]')).toHaveAttribute('data-ui-upload-root', kept ? was : is);
        await expect(field.locator('[data-ui-part="input"]')).toHaveAttribute('name', name);
        await expect(field.locator('[data-ui-part="input"]')).toHaveValue(kept ? /^sc1\./ : '');
        await expect(field.locator('[data-ui-upload-status]')).toHaveText(kept ? 'me.png' : '');
        expect(await field.locator('input[type="file"]').evaluate((input: HTMLInputElement) => input.files!.length)).toBe(kept ? 1 : 0);
    });
}

for (const [what, shrinking] of [['an upload on its way to', false], ['a picture still being made smaller for', true]] as const) test(`${what} a field that is no more ends with it, and what waited for it goes on`, async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const field = part(page.locator('[data-test="upload-form"]'), 'avatar');
    await drawnAs(page, 'uci_photo_of_bob', 'avatar');
    const sent = await fiveMinutesLater(page);
    let letGo = () => {};
    let uploads = 0;
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    await page.route('**/__semitexa_hug', async (route) => {
        if ((route.request().headers()['content-type'] ?? '').startsWith('multipart/')) { uploads++; await held; }
        await route.fallback().catch(() => {}); // the page gave it up
    });
    if (shrinking) {
        await page.exposeFunction('letGo', () => held);
        await page.evaluate(() => {
            // The picture is read through an image of its own (image-shrink.js), which has not loaded until then.
            window.Image = class extends window.Image {
                set src(url: string) { (window as any).letGo().then(() => { super.src = url; }); }
            };
        });
    }
    await page.evaluate(() => {
        (window as any).ended = 0;
        document.addEventListener('ui-upload:end', () => { (window as any).ended++; });
    });

    await field.locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
    await expect(field.locator('[data-ui-uploading]')).toHaveCount(1);
    await field.locator('[data-ui-part="input"]').dispatchEvent('change');
    await expect.poll(() => events(sent)).toContain('platform.field.change');

    await expect(field.locator('[data-ui-uploading]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as any).ended)).toBe(1);
    letGo();
    await page.waitForTimeout(500);
    await expect(field.locator('[data-ui-part="input"]')).toHaveValue('');
    expect(await page.evaluate(() => (window as any).ended)).toBe(1);
    expect(uploads).toBe(shrinking ? 0 : 1);
});

test('a field the server draws anew of its own accord is as the server says, without the file', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const field = part(page.locator('[data-test="upload-form"]'), 'avatar');
    const drawn = await field.evaluate((root) => root.outerHTML);
    await field.locator('input[type="file"]').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: PNG });
    await expect(field.locator('[data-ui-upload-status]')).toHaveText('me.png');

    await field.evaluate((root, html) => (window as any).SemitexaUi.morph(root, document.createRange().createContextualFragment(html).firstElementChild), drawn);

    await expect(field.locator('[data-ui-part="input"]')).toHaveValue('');
    await expect(field.locator('[data-ui-upload-status]')).toHaveText('');
});

test('a table keeps its rows, its filters and its selection when an action of its rows is signed again', async ({ page }) => {
    await page.goto('/playground/auth/login', { waitUntil: 'domcontentloaded' });
    await page.locator('input[name="username"]').fill('admin');
    await page.locator('input[name="password"]').fill('changeme');
    await Promise.all([page.waitForURL(/login=ok/), page.locator('[data-ui-component="platform.sign-in"] button[type="submit"]').click()]);
    // Products no site has: the server reads the action's new context, and changes nothing.
    const products = ['Lamp', 'Chair', 'Table'].map((name) => ({ id: `none-${name}`, name, sku: name.toLowerCase(), status: 'draft', price: '2.00', stock: 5, featured: false, launchDate: null, updatedAt: '2026-11-02T10:00:00+00:00' }));
    await page.route('**/playground/products**', async (route) => {
        if (route.request().method() === 'OPTIONS') {
            const response = await route.fetch();
            return route.fulfill({ response, json: { ...(await response.json()), modes: ['plain'] } });
        }
        return route.request().isNavigationRequest() ? route.continue() : route.fulfill({ json: { data: products, meta: { pagination: { mode: 'page', page: 1, perPage: 25, total: 3, pageCount: 1, hasNext: false, hasPrevious: false } } } });
    });
    await page.goto('/playground/products', { waitUntil: 'domcontentloaded' });
    const table = page.locator('[data-ui-grid-v2="crud"][data-ui-grid-v2-state="ready"]');
    await table.locator('tbody input[type="checkbox"]').first().check();
    const seen = () => table.evaluate((grid) => ({
        parts: Array.from(grid.children, (part) => part.tagName + (part.getAttributeNames()[0] ?? '')).filter((part) => !part.startsWith('DIALOG')),
        rows: Array.from(grid.querySelectorAll('tbody tr'), (row) => row.textContent),
        chosen: Array.from(grid.querySelectorAll<HTMLInputElement>('tbody input[type="checkbox"]'), (box) => box.checked),
        fields: Array.from(grid.querySelectorAll('[data-ui-grid-form] [name]'), (field) => field.getAttribute('name')),
    }));
    const before = await seen();
    expect(before.rows).toHaveLength(3);
    expect(before.chosen).toEqual([true, false, false]);
    expect(before.fields.length).toBeGreaterThan(0);
    const sent = await fiveMinutesLater(page);

    const answered = page.waitForResponse((answer) => answer.request().postData()?.includes('platform.grid.invoke') === true && answer.status() === 200);
    await table.locator('[data-ui-grid-bulk]').getByRole('button', { name: 'Activate', exact: true }).click();
    await answered;

    expect(events(sent)).toEqual(['platform.grid.invoke expired', 'platform.grid.refresh', 'platform.grid.invoke']);
    expect(sent[2].payload.value).toMatchObject({ op: 'activate', ids: ['none-Lamp'] });
    expect(await seen()).toEqual(before);
});

test('the command palette keeps the commands of the page when its search is signed again', async ({ page }) => {
    await page.goto('/ui-playground', { waitUntil: 'networkidle' });
    const palette = page.locator('dialog[ui-command-dialog]');
    await page.keyboard.press('Control+k');
    const sent = await fiveMinutesLater(page);

    await palette.getByRole('combobox').fill('form');
    await expect(palette.locator('[data-ui-patch-target="server-results"]')).toHaveAttribute('data-query', 'form');

    expect(events(sent)).toEqual(['platform.command-palette.input expired', 'platform.command-palette.refresh', 'platform.command-palette.input']);
    await expect(palette.locator('[ui-command-section="page"]').getByRole('option').first()).toBeVisible();
    await expect(palette.getByRole('combobox')).toHaveValue('form');
});
