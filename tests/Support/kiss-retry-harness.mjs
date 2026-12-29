// Runs the SHIPPED event-runtime.js on a live page whose KISS stream the
// server refuses, for EventRuntimeKissRetryAfterRefusalTest.
// stdin: {runtime, core, steps, deferred?, mode?, locale?, words?}; core is ui-core.js, whose wordsOf() it imports, words what
// the page gives the scripts in its language; deferred is the page's deferred
// request id (its first stream carries it), mode the page's transport mode
// (live by default), locale the language the page names. A step is {subscribe: '<feed>'} (a feed subscribes
// through window.SemitexaUi.sse), {refuse: true} (the newest open stream fails
// as a 429 or a 502 does: the browser gives it up, whatever it was before), {drop: true} (its connection
// breaks, and the browser itself will ask again), {connect: true} (the newest open stream
// connects; {connect: '<id>'}: and its frame has that id), {visible: true} (the tab comes to the front),
// {attach: '<url>'} (a script of the application attaches a stream of its own), {detach: true} (and takes the last one off again),
// {end: true} (the server says on the newest open stream that asking again cannot help), {elapse: ms} (the clock moves; timeouts due fire) or {swap: true | '<session>'}
// (a shell navigation swapped the page in, with a session of its own when named, in the step's `locale`), {deny: '<feed>'} (the server answers
// that feed's latest subscribe with `ui.error`, or with the step's `as`; '' names an
// id nobody holds), {frame: '<feed>'} (its rows, or the step's `rows`, arrive), {view: '<feed>'}
// and {leave: '<feed>'} (its consumer sends a view, or unsubscribes), {dispatched: true} (a UI event's
// answer streamed a patch: a drain page opens its drain) or {close: true} (the
// newest open stream gets the server's `close` frame, with the step's `reason`).
// stdout: the streams the page opened (url, closed), the language each names and the place it goes on from, what each feed heard
// (unavailable with its paused flag, resumed), the stream controls posted
// through HUG, the transport events the page heard, and the timeouts left.
import { readFileSync } from 'node:fs';

const scenario = JSON.parse(readFileSync(0, 'utf8'));
const SESSION = 'sess_harness';

let clock = 1000;
let timerId = 0;
let timeouts = [];
const fakeSetTimeout = (fn, ms) => { timeouts.push({ id: ++timerId, at: clock + (ms || 0), fn }); return timerId; };
const fakeClearTimeout = (id) => { timeouts = timeouts.filter((t) => t.id !== id); };

class FakeEvent {
    constructor(type, init = {}) { this.type = type; this.detail = init.detail; this.bubbles = !!init.bubbles; }
    preventDefault() {}
    stopPropagation() {}
}

const docListeners = {};
const heard = [];
const meta = (content) => ({ getAttribute: (n) => (n === 'content' ? content : null) });
const metas = { 'semitexa-ui-sse-session': meta(SESSION), 'semitexa-ui-transport-mode': meta(scenario.mode || 'live') };
if (typeof scenario.locale === 'string') { metas['semitexa-ui-locale'] = meta(scenario.locale); }
if (scenario.words) { metas['semitexa-ui-words'] = meta(JSON.stringify(scenario.words)); }
const stubElement = () => ({
    addEventListener() {}, removeEventListener() {}, appendChild() {}, setAttribute() {}, getAttribute() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; }, contains() { return false; }, children: [], style: {},
});
const fakeDocument = {
    readyState: 'complete',
    visibilityState: 'visible',
    hidden: false,
    body: stubElement(),
    documentElement: stubElement(),
    head: stubElement(),
    addEventListener(type, fn) { (docListeners[type] ||= []).push(fn); },
    removeEventListener(type, fn) { docListeners[type] = (docListeners[type] || []).filter((f) => f !== fn); },
    dispatchEvent(ev) {
        if (ev.type.startsWith('semitexa:ui-sse:')) {
            const d = ev.detail || {};
            heard.push({ type: ev.type, retrying: d.retrying, attempts: d.attempts, retryInMs: d.retryInMs });
        } else if (ev.type === 'semitexa:ui-toast') {
            heard.push({ type: ev.type, message: ev.detail.message });
        }
        (docListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
        return true;
    },
    querySelector(sel) {
        const m = /meta\[name="([^"]+)"\]/.exec(sel);
        return m && metas[m[1]] ? metas[m[1]] : null;
    },
    querySelectorAll() { return []; },
    createElement: stubElement,
    getElementById() { return null; },
};

const streams = [];
class FakeEventSource {
    constructor(url) { this.url = url; this.listeners = {}; this.closed = false; this.readyState = 0; this.onerror = null; this.onmessage = null; streams.push(this); }
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    close() { this.closed = true; this.readyState = 2; }
}
FakeEventSource.OPEN = 1;

const hugs = [];
const hug = (body) => { if (body && body.stream) { hugs.push({ op: body.stream.op, feed: body.stream.feed, id: body.stream.subscriptionId }); } return Promise.resolve({ ok: true, status: 200, data: {} }); };
// Every id the runtime mints differs, without the real clock: a distinct byte pattern per call.
let mints = 0;
const fakeCrypto = { getRandomValues(bytes) { mints++; for (let i = 0; i < bytes.length; i++) { bytes[i] = (mints * 31 + i) & 0xff; } return bytes; } };
const fakeWindow = { location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' }, addEventListener() {}, removeEventListener() {}, crypto: fakeCrypto };
if (typeof scenario.deferred === 'string') {
    fakeWindow.__SSR_DEFERRED = { requestId: scenario.deferred };
}
const fakeMath = Object.create(Math);
fakeMath.random = () => 0.5; // jitter factor 1.0: the waits are the nominal ones

const source = readFileSync(scenario.runtime, 'utf8')
    .replace(/^import\s[^;]+;\s*$/m, '')
    .replace(/^export\s[^\n]*$/gm, '');
const wordsOf = new Function(`return ${/function wordsOf\([^]+?\n    \}/.exec(readFileSync(scenario.core, 'utf8'))[0]}`)();
if (/^\s*(import|export)\s/m.test(source)) { throw new Error('the runtime has an import or export this harness does not handle'); }
new Function(
    'withCsrf', 'mount', 'envelope', 'hug', 'wordsOf', 'window', 'document', 'Event', 'CustomEvent', 'EventSource', 'Math', 'setTimeout', 'clearTimeout', 'MutationObserver', 'fetch',
    source,
)((opts) => opts, () => ({}), (x) => x, hug, wordsOf, fakeWindow, fakeDocument, FakeEvent, FakeEvent, FakeEventSource, fakeMath, fakeSetTimeout, fakeClearTimeout, undefined, () => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve('') }));

const feeds = {};
const handles = {};
const rows = {};
let detach = null;
const newestOpen = () => [...streams].reverse().find((s) => !s.closed);
const settle = () => new Promise((resolve) => setImmediate(resolve));

for (const step of scenario.steps) {
    if (step.subscribe) {
        const name = step.subscribe;
        feeds[name] = [];
        const handle = fakeWindow.SemitexaUi.sse.subscribe(
            { feed: name }, {}, (frame) => { if (frame._type === 'ui.collection.data') { (rows[name] ||= []).push(frame.data); } },
            (paused) => feeds[name].push(['unavailable', paused]),
            () => feeds[name].push(['resumed']),
        );
        feeds[name].push(['subscribed', handle.degraded]);
        handles[name] = handle;
    } else if (step.view) {
        handles[step.view].view({ page: 2 });
    } else if (step.leave) {
        handles[step.leave].unsubscribe();
    } else if (step.refuse) {
        const s = newestOpen();
        if (!s) { throw new Error('no open stream to refuse'); }
        s.readyState = 2;
        s.onerror(new FakeEvent('error'));
    } else if (step.drop) {
        const s = newestOpen();
        s.readyState = 0;
        s.onerror(new FakeEvent('error'));
    } else if (step.attach) {
        detach = fakeWindow.SemitexaUi.sse.attach({ url: step.attach });
    } else if (step.detach) {
        detach();
    } else if (step.end) {
        newestOpen().onmessage({ data: JSON.stringify({ reconnect: false }) });
    } else if (step.visible) {
        fakeDocument.dispatchEvent(new FakeEvent('visibilitychange'));
    } else if (step.connect) {
        const s = newestOpen();
        if (!s) { throw new Error('no open stream to connect'); }
        s.readyState = 1;
        (s.listeners.connected || []).forEach((fn) => fn({ data: '{}', target: s, lastEventId: typeof step.connect === 'string' ? step.connect : '' }));
    } else if (step.dispatched) {
        fakeDocument.dispatchEvent(new FakeEvent('semitexa:ui-event:dispatched', { detail: { response: { streamedPatchCount: 1 } } }));
    } else if (step.close) {
        const s = newestOpen();
        (s.listeners.close || []).forEach((fn) => fn({ data: JSON.stringify(step.reason ? { reason: step.reason } : {}) }));
    } else if (typeof step.deny === 'string') {
        const asked = hugs.filter((h) => h.op === 'subscribe' && h.feed === step.deny).pop();
        const data = JSON.stringify({ _type: step.as || 'ui.error', streaming_id: asked ? asked.id : 'sse_nobody', error: step.error || 'subscribe_limit' });
        (newestOpen().listeners[step.as || 'ui.error'] || []).forEach((fn) => fn({ data }));
    } else if (step.frame) {
        const asked = hugs.filter((h) => h.op === 'subscribe' && h.feed === step.frame).pop();
        const data = JSON.stringify({ _type: 'ui.collection.data', streaming_id: asked.id, data: step.rows || [] });
        (newestOpen().listeners['ui.collection.data'] || []).forEach((fn) => fn({ data }));
    } else if (step.swap) {
        if (typeof step.swap === 'string') { metas['semitexa-ui-sse-session'] = meta(step.swap); }
        if (typeof step.locale === 'string') { metas['semitexa-ui-locale'] = meta(step.locale); }
        fakeDocument.dispatchEvent(new FakeEvent('semitexa:navigation:swapped'));
    } else if (step.elapse) {
        const until = clock + step.elapse;
        for (let due = timeouts.filter((t) => t.at <= until); due.length; due = timeouts.filter((t) => t.at <= until)) {
            const next = due.sort((a, b) => a.at - b.at)[0];
            clock = next.at;
            fakeClearTimeout(next.id);
            next.fn();
            await settle();
        }
        clock = until;
    }
    await settle();
}

process.stdout.write(JSON.stringify({
    streams: streams.map((s) => ({ kiss: s.url.includes('/__semitexa_kiss'), live: s.url.includes('mode=live'), deferred: s.url.includes('deferred_request_id='), closed: s.closed })),
    languages: streams.map((s) => new URL(s.url, 'http://localhost').searchParams.get('locale')),
    places: streams.map((s) => new URL(s.url, 'http://localhost').searchParams.get('last_event_id')),
    feeds,
    rows,
    hugs,
    heard,
    pendingTimeouts: timeouts.map((t) => t.at - clock),
}));
