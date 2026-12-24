// Runs the SHIPPED navigation.js for NavigationReleaseTest: a move from /a to /b in an open tab.
// stdin: {script: its path, here: the addresses the tab has loaded, answer: the assets the server names for /b,
//         unlinked: the scripts of it that cannot run on what the tab has,
//         again: whether the link is clicked once more while the first of its files is on the way}.
// stdout: {said: what the tab calls itself, loaded: what it added, shown: whether it put the page in,
//          left: what it handed to the browser, listening: how many listeners it left on the window}.
import { readFileSync } from 'node:fs';

const scenario = JSON.parse(readFileSync(0, 'utf8'));
const seen = { said: null, loaded: [], shown: false, left: [] };
let second = null;

const tag = (address) => ({ getAttribute: (name) => (name === (address.includes('.css') ? 'href' : 'src') ? address : null) });
const region = { getAttribute: () => null, hasAttribute: () => true, focus() {}, querySelectorAll: () => [], replaceWith() { seen.shown = true; } };
const live = { textContent: '' };
const added = () => {
    const heard = {};
    return { setAttribute() {}, addEventListener: (type, listener) => { heard[type] = listener; }, heard };
};
// A browser fires `load` for a module that does not link too: the window hears of it first.
const windowHears = new Set();
const append = (file) => {
    seen.loaded.push(file.src || file.href);
    if (scenario.again && second === null) second = window.SemitexaNavigation.navigate('/b');
    setTimeout(() => {
        if (scenario.unlinked.includes(file.src)) windowHears.forEach((listener) => listener({}));
        file.heard.load();
    });
};

globalThis.window = globalThis;
globalThis.location = { pathname: '/a', search: '', href: 'https://site.test/a', origin: 'https://site.test', assign: (url) => seen.left.push(url), replace: (url) => seen.left.push(url) };
globalThis.history = { state: null, pushState() {}, replaceState() {} };
globalThis.scrollY = 0;
globalThis.scrollTo = () => {};
globalThis.addEventListener = (type, listener) => { if (type === 'error') windowHears.add(listener); };
globalThis.removeEventListener = (type, listener) => { windowHears.delete(listener); };
globalThis.document = {
    baseURI: 'https://site.test/a', readyState: 'complete', title: 'A',
    body: { appendChild: append, hasAttribute: () => false }, head: { appendChild: append },
    addEventListener() {}, dispatchEvent() {}, getElementById: () => live,
    querySelector: (selector) => (selector.startsWith('[data-shell-region') ? region : [...scenario.here, ...seen.loaded].map(tag).find((file) => selector.endsWith(`="${file.getAttribute('src') || file.getAttribute('href')}"]`)) || null),
    querySelectorAll: (selector) => [...scenario.here, ...seen.loaded].filter((address) => selector.split(', ').includes(address.includes('.css') ? 'link[rel="stylesheet"][href]' : 'script[src]')).map(tag),
    createElement: (name) => (name === 'template' ? { content: { firstElementChild: region, querySelectorAll: () => [] } } : added()),
};
globalThis.fetch = (url, options) => {
    seen.said = options.headers['X-Semitexa-Shell'];
    return Promise.resolve({
        ok: true,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ shell: true, url, title: 'B', regions: { main: '<main></main>' }, assets: scenario.answer }),
    });
};

await import('data:text/javascript;base64,' + readFileSync(scenario.script).toString('base64'));
await window.SemitexaNavigation.navigate('/b');
await second;
process.stdout.write(JSON.stringify({ ...seen, listening: windowHears.size }), () => process.exit(0));
