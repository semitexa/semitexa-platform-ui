import { expect, type Page, test } from '@playwright/test';

/**
 * A stream that is refused once: too many are open from this address (429), or the proxy has no
 * application behind it while that restarts (502). The browser never asks for such a stream again
 * by itself, so the page has to. Which waits it keeps, and when it gives up, is told by
 * EventRuntimeKissRetryAfterRefusalTest.
 */
const FORMS = '/ui-playground/components/form';

/** The page's streams as it hears of them. */
const heard = async (page: Page) => {
    await page.evaluate(() => {
        const streams = ((window as unknown as { streams: string[] }).streams = []) as string[];
        for (const what of ['connected', 'reconnected', 'unavailable', 'expired']) document.addEventListener(`semitexa:ui-sse:${what}`, () => streams.push(what));
    });
    return () => page.evaluate(() => (window as unknown as { streams: string[] }).streams);
};

test('a form gets the answer that a refused stream was to bring, and is saved again', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const form = page.locator('[data-test="lifecycle"]');
    const streams = await heard(page);
    let asked = 0;
    await page.route(/\/__semitexa_kiss\?.*mode=drain/, (route) => (asked++ === 0 ? route.fulfill({ status: 429, headers: { 'retry-after': '30' }, body: '' }) : route.continue()));

    const outcomes = await form.evaluate(async (root) => {
        const outcomes: string[] = [];
        for (const what of ['submit', 'accepted', 'rejected', 'invalid']) root.addEventListener(`ui-form:${what}`, () => outcomes.push(what));
        const field = root.querySelector<HTMLInputElement>('input[name="newsletter_email"]')!;
        const until = async (held: boolean) => { while (field.readOnly !== held) await new Promise((done) => { setTimeout(done); }); };
        // The second one goes as soon as the form takes it: with the token the first answer brought.
        for (const text of ['ada@example.test', 'lin@example.test']) {
            field.value = text;
            field.dispatchEvent(new Event('input', { bubbles: true }));
            root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
            await until(true);
            await until(false);
        }
        return outcomes;
    });

    expect(outcomes).toEqual(['submit', 'accepted', 'submit', 'accepted']);
    expect(asked).toBe(3);
    expect(await streams()).toEqual(['unavailable', 'connected', 'connected', 'reconnected']);
});

test('a live page whose stream comes back to a 502 is live again', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const streams = await heard(page);
    // It connects and breaks, and the browser asks again after 100 ms. The one after the refusal holds.
    const body = (retry: number) => ({ contentType: 'text/event-stream', body: `retry: ${retry}\n\nevent: connected\ndata: {}\n\n` });
    let asked = 0;
    await page.route(/\/__semitexa_kiss\?.*mode=live/, (route) => route.fulfill([body(100), { status: 502, body: 'Bad Gateway' }, body(600_000)][Math.min(asked++, 2)]));

    await page.evaluate(() => {
        const { sse } = (window as unknown as { SemitexaUi: { sse: { subscribe: (feed: object, params: object, frame: () => void) => void } } }).SemitexaUi;
        sse.subscribe({ feed: 'e2e.none' }, {}, () => {});
    });

    // The first wait of a stream that had been open is five seconds, a fifth more or less.
    await expect.poll(streams, { timeout: 9000 }).toEqual(['connected', 'unavailable', 'connected', 'reconnected']);
    expect(asked).toBe(3);
});
