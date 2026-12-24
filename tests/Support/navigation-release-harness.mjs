// Runs the SHIPPED navigation.js for NavigationReleaseTest: a move from /a to /b in an open tab.
// stdin: {script: its path, here: the addresses the tab has loaded, answer: the assets the server names for /b,
//         carried: the addresses of the module scripts inside its region,
//         unlinked: the modules that cannot run on what the tab has, waiting: those that never finish,
//         noise: whether a timer of the tab throws while a file is on its way,
//         again: whether the link is clicked once more while the first of its files is on the way}.
// stdout: {said: what the tab calls itself, loaded: what it added, shown: whether it put the page in,
//          left: what it handed to the browser, listening: how many listeners it left on the window}.
import { readFileSync } from 'node:fs';

const SITE = 'https://site.test/a';
const scenario = JSON.parse(readFileSync(0, 'utf8'));
const seen = { said: null, loaded: [], shown: false, left: [] };
let second = null;

// What import() says of an address, as a browser answers: a module that ran, one that does not link, one that
// still waits. A classic script is no module, so asking for it so is an error here. node loads no https: address,
// so the shipped file's import() is pointed at this.
const modules = [...scenario.carried, ...((scenario.answer && scenario.answer.js) || []).filter((asset) => asset.type === 'module').map((asset) => asset.src)];
const names = (list, address) => list.some((name) => new URL(name, SITE).href === address);
globalThis.importOf = async (address) => {
    if (!names(modules, address)) throw new Error(address + ' is not a module of the page');
    const code = names(scenario.unlinked, address) ? "import { gone } from 'data:text/javascript,export const here = 1';"
        : (names(scenario.waiting, address) ? 'await new Promise(() => {});' : '');
    return import('data:text/javascript,' + encodeURIComponent(code + '//' + address));
};

const tag = (address) => ({ getAttribute: (name) => (name === (address.includes('.css') ? 'href' : 'src') ? address : null) });
const element = (attributes = {}) => {
    const heard = {};
    return {
        heard,
        get attributes() { return Object.entries(attributes).map(([name, value]) => ({ name, value })); },
        getAttribute: (name) => attributes[name] ?? null,
        setAttribute(name, value) { attributes[name] = value; },
        addEventListener: (type, listener) => { heard[type] = listener; },
        // Read back, an address is absolute.
        get src() { return attributes.src === undefined ? '' : new URL(attributes.src, SITE).href; },
        set src(value) { attributes.src = value; },
        replaceWith(script) { carried = carried.filter((other) => other.getAttribute('src') !== attributes.src); append(script); },
    };
};
let carried = scenario.carried.map((src) => element({ type: 'module', src }));
const region = {
    getAttribute: () => null, hasAttribute: () => true, focus() {},
    querySelectorAll: (selector) => (selector === 'script' ? carried : []),
    replaceWith() { seen.shown = true; },
};
const live = { textContent: '' };
// A browser fires `load` for a module that does not link too, and an error of anything in the tab reaches the window.
const windowHears = new Set();
const append = (file) => {
    seen.loaded.push(file.getAttribute('src') ?? file.href);
    if (scenario.again && second === null) second = window.SemitexaNavigation.navigate('/b');
    setTimeout(() => {
        if (scenario.noise || names(scenario.unlinked, file.src)) windowHears.forEach((listener) => listener({}));
        file.heard.load();
    });
};

globalThis.window = globalThis;
globalThis.location = { pathname: '/a', search: '', href: SITE, origin: 'https://site.test', assign: (url) => seen.left.push(url), replace: (url) => seen.left.push(url) };
globalThis.history = { state: null, pushState() {}, replaceState() {} };
globalThis.scrollY = 0;
globalThis.scrollTo = () => {};
globalThis.addEventListener = (type, listener) => { if (type === 'error') windowHears.add(listener); };
globalThis.removeEventListener = (type, listener) => { windowHears.delete(listener); };
globalThis.document = {
    baseURI: SITE, readyState: 'complete', title: 'A',
    body: { appendChild: append, hasAttribute: () => false }, head: { appendChild: append },
    addEventListener() {}, dispatchEvent() {}, getElementById: () => live,
    querySelector: (selector) => (selector.startsWith('[data-shell-region') ? region : [...scenario.here, ...seen.loaded].map(tag).find((file) => selector.endsWith(`="${file.getAttribute('src') || file.getAttribute('href')}"]`)) || null),
    querySelectorAll: (selector) => (selector === 'script[type="application/x-semitexa-inert"]'
        ? carried.filter((script) => selector.includes(script.getAttribute('type')))
        : [...scenario.here, ...seen.loaded].filter((address) => selector.split(', ').includes(address.includes('.css') ? 'link[rel="stylesheet"][href]' : 'script[src]')).map(tag)),
    createElement: (name) => (name === 'template' ? { content: { firstElementChild: region, querySelectorAll: () => carried } } : element()),
};
globalThis.fetch = (url, options) => {
    seen.said = options.headers['X-Semitexa-Shell'];
    return Promise.resolve({
        ok: true,
        headers: { get: () => 'application/json' },
        json: () => Promise.resolve({ shell: true, url, title: 'B', regions: { main: '<main></main>' }, assets: scenario.answer }),
    });
};

await import('data:text/javascript;base64,' + Buffer.from(readFileSync(scenario.script, 'utf8').replaceAll('import(', 'importOf(')).toString('base64'));
await window.SemitexaNavigation.navigate('/b');
await second;
process.stdout.write(JSON.stringify({ ...seen, listening: windowHears.size }), () => process.exit(0));
