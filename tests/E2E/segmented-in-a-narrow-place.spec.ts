import { expect, type Locator, test } from '@playwright/test';

/**
 * tk-segmented-control-is-wider-than-a-phone: options that do not fit beside each other go on in a second row. They
 * stood outside the bar, and the page of a phone scrolled sideways.
 */
const PAGE = '/ui-playground/components/display';
const WORDS = ['15 хвилин', '1 година', '4 години', '8 годин'];

/** The rows the options stand in, whether each is inside the bar, and the bar inside its place. */
const drawn = (bar: Locator) => bar.evaluate((el) => {
    const [place, box] = [el.parentElement!.getBoundingClientRect(), el.getBoundingClientRect()];
    const labels = [...el.querySelectorAll('label')].map((label) => label.getBoundingClientRect());

    return {
        options: labels.length,
        rows: new Set(labels.map((label) => Math.round(label.top))).size,
        inside: box.right <= place.right && labels.every((label) => label.left >= box.left && label.right <= box.right && label.bottom <= box.bottom),
        width: Math.round(box.width),
        height: Math.round(box.height),
    };
});

const say = (bar: Locator, words: string[]) => bar.evaluate((el, said) => {
    const label = el.querySelector('label')!;
    el.replaceChildren(...said.map((word) => {
        const option = label.cloneNode(true) as HTMLElement;
        option.querySelector('span')!.textContent = word;

        return option;
    }));
}, words);

const place = (bar: Locator, css: string) => bar.evaluate((el, given) => { el.parentElement!.style.cssText = given; }, css);

test('options that do not fit go on in a second row, and those that fit stay in one', async ({ page }) => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const bar = page.locator('[data-test="segmented"] [ui="segmented"]');
    await say(bar, WORDS);
    await place(bar, 'inline-size: 600px');
    const wide = await drawn(bar);
    expect(wide).toMatchObject({ options: 4, rows: 1, inside: true });

    await place(bar, 'inline-size: 240px');
    expect(await drawn(bar)).toMatchObject({ options: 4, rows: 2, inside: true });

    // One longer than the whole place goes on inside itself.
    await say(bar, [...WORDS, 'До самого кінця мого робочого дня']);
    expect(await drawn(bar)).toMatchObject({ options: 5, rows: 3, inside: true });

    // And so does one that is a single word, which has no place to go on at.
    await say(bar, [...WORDS, 'Найвідповідальнішийпрацівникмісяця']);
    expect(await drawn(bar)).toMatchObject({ options: 5, rows: 3, inside: true });
    expect(await bar.evaluate((el) => {
        const word = document.createRange();
        word.selectNodeContents([...el.querySelectorAll('span')].at(-1)!);

        return word.getBoundingClientRect().right <= el.getBoundingClientRect().right;
    }), 'its letters too, not the box around them alone').toBe(true);

    await say(bar, WORDS);
    await place(bar, 'inline-size: 600px');
    expect(await drawn(bar), 'room for them again').toEqual(wide);
});

test('a column that takes its width from the bar is not made wider by it', async ({ page }) => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const bar = page.locator('[data-test="segmented"] [ui="segmented"]');
    await say(bar, [...WORDS, ...WORDS]);
    await bar.evaluate((el) => {
        el.id = 'the-bar';
        const column = document.createElement('div');
        column.style.cssText = 'display: grid; inline-size: 240px';
        column.append(document.createElement('div'));
        column.firstElementChild!.append(el);
        document.body.prepend(column);
    });

    expect(await drawn(page.locator('#the-bar'))).toMatchObject({ options: 8, inside: true });
    expect(await page.locator('#the-bar').evaluate((el) => Math.round(el.parentElement!.getBoundingClientRect().width))).toBe(240);
});

test('icons stay in one row where the bar around them is short of room', async ({ page }) => {
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const bar = page.locator('[data-test="segmented"] [ui="segmented"]');
    await bar.evaluate((el) => {
        el.setAttribute('ui-icon-only', '');
        el.querySelectorAll('label > span').forEach((text) => text.insertAdjacentHTML('beforebegin', '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"></svg>'));
    });
    const icons = () => bar.locator('svg').evaluateAll((drawings) => drawings.map((icon) => Math.round(icon.getBoundingClientRect().width)));
    expect(await icons()).toEqual([16, 16, 16]);
    await place(bar, 'display: flex; inline-size: 40px');

    expect(await drawn(bar)).toMatchObject({ options: 3, rows: 1 });
    expect(await icons(), 'an icon is not made smaller, or it would be no icon at all').toEqual([16, 16, 16]);
});
