import { expect, type Page, test } from '@playwright/test';

/**
 * tk-grid-dates-are-in-the-browsers-language: a date is words, so it is in the language of the page, whatever the
 * browser speaks. The time stays that of UTC, in which it was stored.
 */
const PAGE = '/ui-playground/components/grid';
const CONTRACT = {
    name: 'grid.dates',
    modes: ['plain'],
    collection: { pagination: { modes: ['page'], defaultPerPage: 25, perPageOptions: [25] } },
    output: { idField: 'id', fields: [{ name: 'id' }, { name: 'seen' }, { name: 'born' }] },
    ui: { columns: [{ field: 'seen', label: 'Seen', format: 'datetime' }, { field: 'born', label: 'Born', format: 'date' }] },
};
const ROW = { id: 'p1', seen: '2026-05-31T22:39:00Z', born: '1990-05-31' };

/** The two dates of the page's grid, with `lang` on the element around it and none that a browser knows further out. */
async function dates(page: Page, lang: string | null): Promise<string[]> {
    await page.route('**/ui-playground/components/grid/feed**', (route) => route.fulfill({
        json: route.request().method() === 'OPTIONS'
            ? CONTRACT
            : { data: [ROW], meta: { pagination: { mode: 'page', page: 1, perPage: 25, total: 1, pageCount: 1, hasNext: false, hasPrevious: false } } },
    }));
    await page.addInitScript((around) => {
        new MutationObserver((_, watch) => {
            const grid = document.querySelector('[data-ui-grid-v2]');
            if (!grid) return;
            watch.disconnect();
            document.documentElement.setAttribute('lang', 'fr');
            if (around === null) {
                document.querySelectorAll('[lang]').forEach((one) => one.removeAttribute('lang'));
            } else {
                grid.parentElement!.setAttribute('lang', around);
            }
        }).observe(document, { childList: true, subtree: true });
    }, lang);
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const times = page.locator('[data-ui-grid-v2] [data-ui-grid-row-id="p1"] time');
    await expect(times).toHaveCount(2, { timeout: 15_000 });
    expect(await times.evaluateAll((all) => all.map((one) => one.getAttribute('datetime')))).toEqual([ROW.seen, ROW.born]);

    // A no-break space of one browser's data is a space of another's.
    return (await times.allTextContents()).map((text) => text.replace(/\s/g, ' '));
}

test.describe('a browser in German', () => {
    test.use({ locale: 'de-DE' });

    test('a page in Ukrainian has its dates in Ukrainian', async ({ page }) => {
        expect(await dates(page, 'uk')).toEqual(['31 трав. 2026 р., 22:39 UTC', '31 трав. 1990 р.']);
    });

    test('a page in Thai has them in Thai, of the years that were stored', async ({ page }) => {
        const [seen, born] = await dates(page, 'th');
        expect(seen).toMatch(/พ\.ค\..*2026/);
        expect(born).toMatch(/พ\.ค\..*1990/);
    });

    for (const [what, lang] of [['a language it does not know', 'tlh'], ['no language at all', '*'], ['no word of its language', null]] as const) {
        test(`a page with ${what} has them in English`, async ({ page }) => {
            expect(await dates(page, lang)).toEqual(['May 31, 2026, 10:39 PM UTC', 'May 31, 1990']);
        });
    }
});

test.describe('a browser in the English of Britain', () => {
    test.use({ locale: 'en-GB' });

    test('a page in English has its dates as Britain writes them', async ({ page }) => {
        expect(await dates(page, 'en')).toEqual(['31 May 2026, 22:39 UTC', '31 May 1990']);
    });

    test('a page in the English of America has them as America does', async ({ page }) => {
        expect(await dates(page, 'en-US')).toEqual(['May 31, 2026, 10:39 PM UTC', 'May 31, 1990']);
    });
});

// The second one says its letters by the country alone.
for (const locale of ['sr-Latn-RS', 'sr-ME']) {
    test.describe(`a browser in Serbian written in Latin letters (${locale})`, () => {
        test.use({ locale });

        test('a page in Serbian keeps its own letters', async ({ page }) => {
            expect((await dates(page, 'sr')).join()).toMatch(/мај/);
        });
    });
}
