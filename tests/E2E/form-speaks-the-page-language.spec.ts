import { expect, test } from '@playwright/test';

/**
 * What the browser says of a form by itself, on a page that gives it words of another language: the
 * status line as the fields are checked one by one, and a part of the page that nothing answers any
 * more. The playground is in English, so the words are given here as a page in Ukrainian gives them
 * (form.html.twig, UiWords::giveToPage()); the field's own check is the server's.
 */
const FORMS = '/ui-playground/components/form';

test('the status line is said in the words of the form', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    const form = page.locator('[data-test="controls"] [data-ui-component="platform.form"], [data-test="controls"][data-ui-component="platform.form"]').first();
    await form.evaluate((root) => root.setAttribute('data-ui-form-words', JSON.stringify({ one_valid: 'Одне поле перевірено.', all_valid: 'Перевірено полів: {count}.', one_invalid: 'Одне поле потребує уваги.' })));
    const status = form.locator('[data-ui-patch-target="form-status"]');

    await form.locator('[data-ui-field-name="summary"] textarea').fill('Words of the page');
    await form.locator('[data-ui-field-name="summary"] textarea').blur();
    await expect(status).toHaveText('Одне поле перевірено.');
    await form.locator('[data-ui-field-name="category"] select').selectOption('guides');
    await expect(status).toHaveText('Перевірено полів: 2.');
    await form.locator('[data-ui-field-name="summary"] textarea').fill('');
    await form.locator('[data-ui-field-name="summary"] textarea').blur();
    await expect(status).toHaveText('Одне поле потребує уваги.');
});

test('a part of the page that is out of date says so in the words of the page', async ({ page }) => {
    await page.goto(FORMS, { waitUntil: 'networkidle' });
    await page.evaluate(() => {
        const words = document.createElement('meta');
        words.name = 'semitexa-ui-words';
        words.content = JSON.stringify({ stale: 'Ця частина сторінки застаріла.', reload: 'Перезавантажити' });
        document.head.append(words);
    });
    // Its context has expired, and so has the token it would be drawn again with.
    await page.route('**/__semitexa_hug', (route) => route.fulfill({ status: 422, json: { error: 'validation', message: 'Validation failed.', context: { errors: { signedContext: ['Signed context expired.'] } } } }));

    await page.locator('[data-test="controls"] [data-ui-field-name="category"] select').selectOption('guides');

    const notice = page.locator('[data-ui-stale-notice]');
    await expect(notice).toHaveText('Ця частина сторінки застаріла. Перезавантажити');
    await expect(notice.getByRole('button', { name: 'Перезавантажити' })).toBeVisible();
});
