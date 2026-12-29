// Runs the SHIPPED calendar-runtime.js on one calendar, for CalendarPullOrderTest.
// stdin: {runtime, dates, steps}. A step is {pull: true} (the feed pauses, so the calendar
// reads its events with a GET), {answer: '<title>'} (the oldest GET in flight answers
// with one event of that title today), {fail: true} (the newest GET never arrives), {error: 500} (the newest GET answers that) or {live: '<title>'} (a live frame brings one).
// stdout: which of the titles the calendar shows after each step.
import { readFileSync } from 'node:fs';

const scenario = JSON.parse(readFileSync(0, 'utf8'));
const now = new Date();
const event = (title) => ({ data: [{ id: title, title, starts_at: now.toISOString(), ends_at: now.toISOString() }] });

let mounted = null;
let feed = null;
const gets = [];
const attrs = {};
const root = {
    innerHTML: '',
    classList: { add() {} },
    addEventListener() {},
    getAttribute: (name) => attrs[name] ?? null,
    querySelector: () => null,
    closest: () => null,
};
const core = {
    esc: String,
    fetchJson: () => Promise.resolve({ ok: true }),
    openFeedChannel: (opts) => { feed = opts; return { mode: () => 'shared', view() {}, close() {} }; },
    mount: (_selector, def) => { mounted = def; },
    wordsOf: () => (_key, english) => english,
    localeOf: () => 'en',
};
const strip = (path) => readFileSync(path, 'utf8').replace(/^import\s[^;]+;\s*$/gm, '').replace(/^export\s+(?=function|const|var|let)/gm, '').replace(/^export\s[^\n]*$/gm, '');
new Function('esc', 'fetchJson', 'openFeedChannel', 'mount', 'wordsOf', 'localeOf', 'window', 'document', 'fetch', strip(scenario.dates) + '\n' + strip(scenario.runtime))(
    core.esc, core.fetchJson, core.openFeedChannel, core.mount, core.wordsOf, core.localeOf, {}, {},
    () => new Promise((resolve, reject) => gets.push({ resolve, reject })),
);
mounted.connect(root);

const titles = scenario.steps.flatMap((step) => [step.answer, step.live]).filter(Boolean);
const shown = [];
for (const step of scenario.steps) {
    if (step.pull) {
        feed.onPull(true);
    } else if (step.answer) {
        gets.shift().resolve({ ok: true, status: 200, json: () => Promise.resolve(event(step.answer)) });
    } else if (step.fail) {
        gets.pop().reject(new Error('offline'));
    } else if (step.error) {
        gets.pop().resolve({ ok: false, status: step.error, json: () => Promise.resolve({ error: 'broken' }) });
    } else {
        feed.onData(event(step.live));
    }
    await new Promise((resolve) => setImmediate(resolve));
    shown.push(titles.filter((title) => root.innerHTML.includes(title)));
}
process.stdout.write(JSON.stringify(shown));
