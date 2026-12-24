// Runs the SHIPPED calendar-runtime.js and date-field-runtime.js, on the shipped ui-core.js and
// calendar-dates.js they import, for RuntimeWordsTest: noon of 24 December 2026, four events that day.
// stdin: {js: the scripts' folder, lang: the language of the element around them, words: {calendar, date_field}}.
// stdout: what each part shows, its texts and labels in the order they stand.
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const scenario = JSON.parse(readFileSync(0, 'utf8'));
const shipped = (name) => pathToFileURL(`${scenario.js}/${name}.js`).href;
const imported = { 'platform-ui/core': shipped('ui-core'), 'platform-ui/dates': shipped('calendar-dates') };
registerHooks({
    resolve: (name, context, next) => (imported[name] ? { url: imported[name], shortCircuit: true } : next(name, context)),
    load: (url, context, next) => (url.startsWith(shipped('').replace('.js', '')) ? { format: 'module', source: readFileSync(new URL(url)), shortCircuit: true } : next(url, context)),
});

const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...at) { super(...(at.length ? at : [2026, 11, 24, 12])); } };
const at = (hour) => new Date(2026, 11, 24, hour).toISOString();
const events = ['One', 'Two', 'Three', 'Four'].map((title, n) => ({ id: title, title, all_day: n === 0, starts_at: at(9 + n), ends_at: at(10 + n) }));

const element = (attributes) => {
    const listeners = {};
    return {
        nodeType: 1, innerHTML: '', value: '',
        classList: { add() {} },
        addEventListener: (type, listener) => { listeners[type] = listener; },
        removeEventListener() {}, setAttribute() {}, appendChild() {}, remove() {}, contains: () => true,
        getAttribute: (name) => attributes[name] ?? null,
        querySelector: () => null, querySelectorAll: () => [],
        matches: (selector) => selector.slice(1, -1) in attributes,
        closest: (selector) => (selector === '[lang]' && scenario.lang !== null ? element({ lang: scenario.lang }) : null),
        hears: (type, target) => listeners[type]({ target, stopPropagation() {}, preventDefault() {} }),
    };
};
const words = (of, attribute) => (scenario.words[of] ? { [attribute]: JSON.stringify(scenario.words[of]) } : {});
const calendar = element({ 'data-ui-calendar': '1', 'data-ui-calendar-endpoint': '/events', 'data-ui-calendar-live': '0', ...words('calendar', 'data-ui-calendar-words') });
const field = element({ 'data-ui-date-field': '1', 'data-ui-date-field-mode': 'datetime', ...words('date_field', 'data-ui-date-field-words') });
const input = element({});
const picker = element({});
field.querySelector = (selector) => (selector === 'input' ? input : null);

globalThis.window = globalThis;
globalThis.MutationObserver = class { observe() {} };
globalThis.document = {
    ...element({}), readyState: 'complete', cookie: '',
    documentElement: { ...element({}), querySelectorAll: (selector) => [calendar, field].filter((root) => root.matches(selector)) },
    createElement: () => picker,
};
globalThis.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ data: events }) });

/** Each text and each label, without the numbers of the days and the times. */
const said = (markup) => [...markup.matchAll(/aria-label="([^"]*)"|>([^<>]+)(?=<)/g)].map((found) => (found[1] ?? found[2]).trim()).filter((text) => !/^[\d:–]*$/.test(text));
const press = (button, id) => calendar.hears('click', { closest: () => element({ 'data-cal': button, 'data-id': id }) });

await import(shipped('calendar-runtime'));
await import(shipped('date-field-runtime'));
await new Promise((resolve) => setImmediate(resolve));
const month = said(calendar.innerHTML);
const editor = () => said(calendar.innerHTML.slice(calendar.innerHTML.indexOf('<form')));
press('new');
const added = editor();
press('edit', 'Two');
const edited = editor();
input.hears('mousedown', input);
process.stdout.write(JSON.stringify({ month, added, edited, picker: said(picker.innerHTML) }));
