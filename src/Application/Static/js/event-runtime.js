/**
 * Semitexa Platform UI — frontend event runtime (capture-only).
 *
 * Scope (this slice):
 *   - Scan the DOM for <script type="application/json" data-ui-event-manifest>
 *     blocks emitted by the server next to each component root.
 *   - Parse manifests and attach delegated DOM listeners on document for
 *     every distinct native event name declared across all manifests.
 *   - On fire: walk up from event.target to the nearest
 *     [data-ui-component-instance-id], find the part element by its
 *     `ui="<part-name>"` attribute, build a structured payload, and
 *     publish it locally — `document` CustomEvent + onCapture() callbacks.
 *
 * NOT in scope:
 *   - No HTTP transport. The runtime never makes a network request.
 *   - No signature verification. The signed `ctx` blob is treated as
 *     opaque and passed through to consumers untouched, matching the
 *     shape the future backend dispatcher will receive.
 *   - No DOM mutation. The runtime never modifies attributes, never
 *     adds nodes, never preventDefaults a captured event.
 *   - No backend dispatch. No UiInteractionDispatcher, no state patches,
 *     no validation, no SSE.
 *
 * Public API (window.SemitexaUi):
 *   .version          string, e.g. '1.0'
 *   .manifests()      returns a snapshot of parsed manifests
 *   .scan(root?)      rescan the document (or a subtree) for new manifests
 *   .onCapture(fn)    register a capture listener; returns unsubscribe fn
 *
 * DOM events also dispatched:
 *   `semitexa:ui-event:captured` on document, detail = captured payload
 *
 * Captured payload shape:
 *   {
 *     component:       string,    // canonical name, e.g. "platform.field"
 *     instanceId:      string,    // per-render id, e.g. "uci_<hex>"
 *     part:            string,    // logical part name, e.g. "input"
 *     event:           string,    // semantic event name, e.g. "change"
 *     updates:         ?string,   // bound value path, e.g. "value"
 *     ctx:             string,    // opaque signed-context blob (sc1.…)
 *     value:           any,       // current part value, when extractable
 *     originalEvent:   Event,     // the native DOM event
 *     manifestVersion: int        // payload.v from the manifest
 *   }
 *
 * Idempotent: re-evaluating this script is a no-op.
 */
// ES module: CSRF plumbing arrives through the import map
// ('platform-ui/core' -> fingerprinted URL); the import graph guarantees
// the core is initialized before this executes. This file itself is
// importable as 'platform-ui/events' (named exports appended at the end).
import { withCsrf, mount, envelope, hug, wordsOf, lock as lockControl, unlock, isLocked, withoutLocks } from 'platform-ui/core';

(function () {
    'use strict';

    // Extend-don't-replace: ui-core.js (and other runtimes) share the
    // window.SemitexaUi namespace. Only bail when THIS runtime already ran —
    // `version` is the marker this file's export sets.
    if (window.SemitexaUi && window.SemitexaUi.version) {
        return;
    }

    var MANIFEST_VERSION = 1;
    var SCANNED_FLAG = '__semitexaUiScanned';


    var captureListeners = [];
    var parsedManifests = []; // {scriptEl, payload}
    var delegatedNativeEvents = {};

    function parseManifestScript(scriptEl) {
        try {
            var text = scriptEl.textContent || scriptEl.innerText || '';
            if (text === '') {
                return null;
            }
            var payload = JSON.parse(text);
            if (!payload || typeof payload !== 'object') {
                return null;
            }
            if (payload.v !== MANIFEST_VERSION) {
                // Refuse unknown versions — runtime must opt in to format changes.
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn(
                        '[semitexa-ui] manifest version mismatch, ignored',
                        { expected: MANIFEST_VERSION, received: payload.v }
                    );
                }
                return null;
            }
            if (!payload.i || typeof payload.i !== 'string') {
                return null;
            }
            if (!payload.c || typeof payload.c !== 'string') {
                return null;
            }
            if (!payload.events || !payload.events.length) {
                // No events declared — still a valid manifest, just inert.
                payload.events = payload.events || [];
            }
            return payload;
        } catch (err) {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] failed to parse manifest', err);
            }
            return null;
        }
    }

    function ensureDelegation(nativeEvent) {
        if (delegatedNativeEvents[nativeEvent]) {
            return;
        }
        delegatedNativeEvents[nativeEvent] = true;
        document.addEventListener(nativeEvent, function (ev) {
            handleNativeEvent(nativeEvent, ev);
        }, true);
    }

    function findInstanceRoot(target) {
        if (!target || !target.closest) {
            return null;
        }
        return target.closest('[data-ui-component-instance-id]');
    }

    function findManifestForInstance(instanceId) {
        for (var i = 0; i < parsedManifests.length; i++) {
            if (parsedManifests[i].payload.i === instanceId) {
                return parsedManifests[i].payload;
            }
        }
        return null;
    }

    /**
     * The element of this part the event happened in, climbing from the target. A
     * part rendered per row is the same name many times: taking the first match in
     * the component, as this did, answered only for the first row and dropped
     * every other click without a word.
     */
    function findPartElement(rootEl, partName, target) {
        if (!rootEl || !partName || !target || !target.closest) {
            return null;
        }
        // Canonical lookup: explicit `data-ui-part="<partName>"` injected
        // by the server-side `ui_part()` Twig helper. This decouples the
        // runtime from the primitive's `ui` alias, so a UiPart can be
        // named independently of the underlying primitive.
        var safe = partName.replace(/"/g, '\\"');
        var explicit = '[data-ui-part="' + safe + '"]';
        var found = target.closest(explicit);
        if (found && rootEl.contains(found)) {
            return found;
        }
        // The part is here, and the event happened outside it.
        if (rootEl.querySelector(explicit)) {
            return null;
        }
        // Back-compat: legacy templates that render the primitive directly
        // (e.g. via `primitive()` + `ui_part_props()`) still emit ui="…"
        // on the primitive root. `ui` is the primitive's alias, so a plain
        // button of the same kind is no part: only the first one is, as ever.
        var legacy = rootEl.querySelector('[ui="' + safe + '"]');
        return legacy && (legacy === target || legacy.contains(target)) ? legacy : null;
    }

    /** Whether this part is drawn more than once in the component: a row each. */
    function partRepeats(rootEl, partName) {
        return !!rootEl && rootEl.querySelectorAll('[data-ui-part="' + cssAttrEscape(partName) + '"]').length > 1;
    }

    function extractValue(partEl, originalEvent) {
        return readControlValue(partEl);
    }

    /**
     * The value of a form control, whatever kind it is:
     *   input / textarea / select      → its string value
     *   select[multiple]               → list of the selected values
     *   input[type=checkbox]           → true / false
     *   input[type=radio]              → its value when checked, else null
     *   a group (fieldset, div) holding checkboxes → list of the checked values
     *   a group holding radios         → the checked value, or null
     */
    function readControlValue(el) {
        if (!el || el.nodeType !== 1) {
            return null;
        }
        try {
            var tag = el.tagName;
            if (tag === 'INPUT') {
                if (el.type === 'checkbox') return !!el.checked;
                if (el.type === 'radio') return el.checked ? el.value : null;
                return el.value;
            }
            if (tag === 'SELECT') {
                if (!el.multiple) return el.value;
                var picked = [];
                for (var o = 0; o < el.options.length; o++) {
                    if (el.options[o].selected) picked.push(el.options[o].value);
                }
                return picked;
            }
            if (tag === 'TEXTAREA') return el.value;
            var boxes = el.querySelectorAll('input[type="checkbox"]');
            if (boxes.length > 0) {
                var checked = [];
                for (var b = 0; b < boxes.length; b++) {
                    if (boxes[b].checked) checked.push(boxes[b].value);
                }
                return checked;
            }
            var radios = el.querySelectorAll('input[type="radio"]');
            if (radios.length > 0) {
                for (var r = 0; r < radios.length; r++) {
                    if (radios[r].checked) return radios[r].value;
                }
                return null;
            }
            if ('value' in el) return el.value;
            return el.getAttribute ? el.getAttribute('value') : null;
        } catch (err) {
            return null;
        }
    }

    function notifyListeners(captured) {
        for (var i = 0; i < captureListeners.length; i++) {
            try {
                captureListeners[i](captured);
            } catch (err) {
                if (typeof console !== 'undefined' && console.error) {
                    console.error('[semitexa-ui] capture listener error', err);
                }
            }
        }
    }

    function handleNativeEvent(nativeEvent, ev) {
        if (morphIsMoving) {
            return;
        }
        var rootEl = findInstanceRoot(ev.target);
        if (!rootEl) {
            return;
        }
        var instanceId = rootEl.getAttribute('data-ui-component-instance-id');
        if (!instanceId) {
            return;
        }
        var manifest = findManifestForInstance(instanceId);
        if (!manifest) {
            return;
        }
        var events = manifest.events;
        for (var i = 0; i < events.length; i++) {
            var entry = events[i];
            if (entry.e !== nativeEvent) {
                continue;
            }
            var partEl = findPartElement(rootEl, entry.p, ev.target);
            if (!partEl) {
                continue;
            }

            // preventDefault for managed `<form>` submits ONLY. The
            // runtime is capture-only by default — input events,
            // change events, click events etc. all bubble through
            // untouched. A native form submit, however, would
            // navigate the browser away before the dispatcher could
            // respond; we hijack ONLY the submit-on-<form>-part case.
            // Other components with declared submit handlers on
            // non-<form> parts (none today) are intentionally NOT
            // affected — they would have to call preventDefault from
            // a capture listener themselves.
            if (nativeEvent === 'submit' && partEl.tagName === 'FORM') {
                try { ev.preventDefault(); } catch (preventErr) { /* ignore */ }
            }

            var captured = {
                component: manifest.c,
                instanceId: manifest.i,
                part: entry.p,
                event: entry.e,
                updates: entry.u || null,
                ctx: entry.ctx,
                value: extractValue(partEl, ev),
                originalEvent: ev,
                element: partEl,
                // Asked now: by the time the answer arrives the rows may be gone,
                // and the form reset.
                repeated: partRepeats(rootEl, entry.p),
                resets: resetsOf(partEl.closest('form')),
                manifestVersion: manifest.v
            };

            // A form already submitting does not submit again (double click,
            // Enter held down): the first answer decides.
            if (nativeEvent === 'submit' && isSubmitInFlight(captured.instanceId)) {
                continue;
            }
            // The form lifecycle opens here; the server closes it with
            // ui-form:accepted / ui-form:rejected / ui-form:invalid.
            if (nativeEvent === 'submit') {
                var formRoot = instanceRoot(captured.instanceId);
                if (formRoot) formRoot.dispatchEvent(new CustomEvent('ui-form:submit', { bubbles: true }));
            }

            if (typeof console !== 'undefined' && console.debug) {
                console.debug(
                    '[semitexa-ui] captured',
                    captured.component + '#' + captured.instanceId,
                    captured.part + '.' + captured.event,
                    captured
                );
            }

            try {
                document.dispatchEvent(new CustomEvent('semitexa:ui-event:captured', {
                    detail: captured,
                    bubbles: false,
                    cancelable: false
                }));
            } catch (err) {
                if (typeof console !== 'undefined' && console.warn) {
                    console.warn('[semitexa-ui] CustomEvent dispatch failed', err);
                }
            }

            sendTimed(captured, entry, rootEl);
        }
    }

    function scanRoot(root) {
        if (!root || !root.querySelectorAll) {
            return 0;
        }
        var scripts = root.querySelectorAll(
            'script[type="application/json"][data-ui-event-manifest]'
        );
        var added = 0;
        for (var i = 0; i < scripts.length; i++) {
            var scriptEl = scripts[i];
            if (scriptEl[SCANNED_FLAG]) {
                continue;
            }
            scriptEl[SCANNED_FLAG] = true;

            var payload = parseManifestScript(scriptEl);
            if (!payload) {
                continue;
            }

            // A re-rendered instance (morph) brings a fresh manifest with fresh
            // signed contexts: it replaces the old one, which is also dropped
            // once its element has left the page.
            for (var k = parsedManifests.length - 1; k >= 0; k--) {
                var old = parsedManifests[k];
                if (old.payload.i === payload.i || (old.scriptEl && old.scriptEl.isConnected === false)) {
                    parsedManifests.splice(k, 1);
                }
            }
            parsedManifests.push({ scriptEl: scriptEl, payload: payload });
            added++;

            for (var j = 0; j < payload.events.length; j++) {
                ensureDelegation(payload.events[j].e);
            }
        }
        return added;
    }

    function scan(root) {
        if (root && root.nodeType === 1 && root.matches &&
            root.matches('script[type="application/json"][data-ui-event-manifest]')) {
            // Caller passed a single manifest script directly.
            return scanRoot(root.parentNode || document);
        }
        return scanRoot(root || document);
    }

    function manifests() {
        // Return a snapshot — callers should not be able to mutate internal state.
        var snapshot = [];
        for (var i = 0; i < parsedManifests.length; i++) {
            var entry = parsedManifests[i];
            snapshot.push({
                instanceId: entry.payload.i,
                component: entry.payload.c,
                events: entry.payload.events.slice(),
                manifestVersion: entry.payload.v
            });
        }
        return snapshot;
    }

    function onCapture(fn) {
        if (typeof fn !== 'function') {
            return function () {};
        }
        captureListeners.push(fn);
        return function unsubscribe() {
            var idx = captureListeners.indexOf(fn);
            if (idx >= 0) {
                captureListeners.splice(idx, 1);
            }
        };
    }

    // Late manifests (deferred components, navigation swaps, morphs) arrive
    // through the one element lifecycle (core.mount) instead of a private
    // MutationObserver; a manifest leaving the page is pruned on the next scan.
    function startObserver() {
        mount('script[type="application/json"][data-ui-event-manifest]', {
            connect: function (scriptEl) {
                // A late-arriving manifest (typical case: SSR-deferred component
                // delivered via the canonical KISS stream) means the initial-load
                // auto-attach skipped this page because parsedManifests was empty
                // at DOMContentLoaded; maybeAutoAttachTransport is idempotent.
                if (scanRoot(scriptEl.parentNode || document) > 0 && typeof maybeAutoAttachTransport === 'function') {
                    try {
                        maybeAutoAttachTransport();
                    } catch (e) {
                        if (typeof console !== 'undefined' && console.warn) {
                            console.warn('[semitexa-ui] late-manifest auto-attach failed', e);
                        }
                    }
                }
            }
        });
    }

    /**
     * Opt-in HTTP transport bridge.
     *
     * Until `transport.attach(...)` is called, the runtime makes ZERO
     * network requests. Once attached, the bridge subscribes to captured
     * events and POSTs `{ctx, payload}` to the configured endpoint.
     *
     * Wire-shape contract:
     *   - The body contains exactly two fields: `ctx` (the opaque signed
     *     blob) and `payload` (a small object with caller-controlled
     *     data, currently `{value}`). Nothing else.
     *   - The bridge MUST NOT serialize component, instance, part, event,
     *     handler, method, class, endpoint, url, route, action, or
     *     dispatcher fields. Routing identity is exclusively inside ctx.
     *   - The bridge does NOT decode or verify ctx — it treats the blob
     *     as opaque, exactly the way the dispatcher expects.
     *   - The bridge does NOT call preventDefault / stopPropagation on
     *     the underlying DOM event.
     *   - When the server response includes a `patches` array, the bridge
     *     applies them through a small SAFE applier (`setText`, `setValue`,
     *     `setAttribute` with a tight attribute allowlist). The applier
     *     never uses innerHTML, never evaluates strings, never accepts
     *     arbitrary CSS selectors, and only ever touches descendants of
     *     the component instance root identified by the signed claims.
     *   - Lifecycle is surfaced through CustomEvents on document:
     *       `semitexa:ui-event:dispatching`  (before fetch)
     *       `semitexa:ui-event:dispatched`   (on 2xx)
     *       `semitexa:ui-event:failed`       (on non-2xx or thrown)
     *       `semitexa:ui-update:before|after` (around each change the server makes
     *                                          that can reach a field, see updatePage)
     *       `semitexa:ui-patch:applied`      (one per successfully applied patch)
     *       `semitexa:ui-patch:failed`       (one per patch that could not apply)
     */
    var attachedTransports = [];

    /**
     * Generate a per-attempt dispatch id.
     *
     * Format: `ui_evt_<32 hex>`. The dispatcher accepts
     * `[A-Za-z0-9][A-Za-z0-9_-]{4,127}`; this format slots in well within
     * those bounds. 128 bits of randomness from
     * `crypto.getRandomValues` — sufficient to make accidental
     * collisions between captured events negligible within a single ctx
     * TTL window.
     *
     * Falls back to Math.random + Date.now if Web Crypto is unavailable
     * (e.g. very old browsers / non-secure contexts). The fallback is
     * NOT cryptographically random — it's only there so we still
     * generate a well-formed id; the replay guard treats dispatchIds as
     * opaque anyway.
     *
     * It is the envelope's `eventId` on HUG; the dispatcher maps
     * `eventId → dispatchId` 1:1 for replay protection.
     */
    function generateDispatchId() {
        return mintHexPrefixedId('ui_evt_', 16);
    }

    /**
     * Per-event correlation id for the canonical envelope. Free-form
     * tracing aid — never used for routing, replay, or security
     * decisions. Server-side this lands in dispatcher logs and in the
     * outbound canonical envelope's `correlationId` field, so clients
     * can correlate request/response without exposing the dispatchId.
     */
    function generateCorrelationId() {
        return mintHexPrefixedId('ui_cor_', 16);
    }

    function mintHexPrefixedId(prefix, byteCount) {
        var hex = '';
        try {
            var crypto = window.crypto || window.msCrypto;
            if (crypto && typeof crypto.getRandomValues === 'function') {
                var bytes = new Uint8Array(byteCount);
                crypto.getRandomValues(bytes);
                for (var i = 0; i < bytes.length; i++) {
                    var b = bytes[i].toString(16);
                    if (b.length < 2) b = '0' + b;
                    hex += b;
                }
                return prefix + hex;
            }
        } catch (e) {
            // fall through to non-crypto fallback
        }
        var rnd = (Math.random().toString(16) + '0000000000000000').slice(2, 18)
            + (Date.now().toString(16) + '0000000000000000').slice(0, 16);
        return prefix + rnd.slice(0, byteCount * 2);
    }

    /**
     * Derive the canonical envelope's `semanticEvent` from the captured
     * payload. The dispatcher uses `semanticEvent` for logging /
     * tracing only — handler identity comes exclusively from the signed
     * context. Format: `<component>.<event>` (e.g. `platform.form.submit`,
     * `platform.field.change`). Stable across releases so log greps
     * keep working.
     */
    function deriveSemanticEvent(captured) {
        var component = captured && typeof captured.component === 'string' ? captured.component : 'platform.ui';
        var event = captured && typeof captured.event === 'string' ? captured.event : 'event';
        return component + '.' + event;
    }

    /**
     * HUG — `POST /__semitexa_hug` (semitexa-ssr's `HugEventHandler`) — is
     * the one inbound door for every UI event; KISS (`/__semitexa_kiss`) is
     * the one stream back. The body is always the canonical envelope.
     */
    var DEFAULT_TRANSPORT_ENDPOINT = '/__semitexa_hug';

    // ---- Input timing (#[UiOn(debounce:, throttle:)]) ---------------------
    //
    // The manifest says WHEN to send (d = debounce ms, t = throttle ms); it
    // never changes what the server accepts. Debounce sends the LAST value
    // after a pause; throttle sends the first at once and the last at the end
    // of the window. A form submit first sends every pending debounce inside
    // it, so the server validates what the user actually typed.
    var PENDING_DEBOUNCE = {};   // key -> { timer, captured }
    var THROTTLES = {};          // key -> { last, timer, captured }

    var ELEMENT_KEYS = new WeakMap();
    var nextElementKey = 0;

    function elementKey(el) {
        if (!ELEMENT_KEYS.has(el)) ELEMENT_KEYS.set(el, ++nextElementKey);
        return ELEMENT_KEYS.get(el);
    }

    function timingKey(captured) {
        var key = captured.instanceId + '|' + captured.part + '|' + captured.event;
        // Rows share a part's name and not its value: an edit in row 2 must not
        // cancel the one still waiting in row 1.
        return partRepeats(instanceRoot(captured.instanceId), captured.part) && captured.element
            ? key + '|' + elementKey(captured.element)
            : key;
    }

    function sendTimed(captured, entry, rootEl) {
        if (captured.event === 'submit') {
            flushPendingWithin(rootEl);
            // A submit is answered after everything the form already sent — its
            // fields' changes, its own flushed input (a re-render) — which would
            // otherwise land after the submit's verdict and overwrite it.
            if (inFlightWithin(rootEl)) {
                SUBMIT_WAITERS.push({ rootEl: rootEl, captured: captured, entry: entry });
                return;
            }
        }
        var key = timingKey(captured);
        var debounce = typeof entry.d === 'number' && entry.d > 0 ? entry.d : 0;
        var throttle = typeof entry.t === 'number' && entry.t > 0 ? entry.t : 0;
        if (debounce > 0) {
            var pending = PENDING_DEBOUNCE[key];
            if (pending) clearTimeout(pending.timer);
            PENDING_DEBOUNCE[key] = {
                captured: captured,
                timer: setTimeout(function () {
                    delete PENDING_DEBOUNCE[key];
                    notifyListeners(captured);
                }, debounce)
            };
            return;
        }
        if (throttle > 0) {
            var now = Date.now();
            var state = THROTTLES[key] || (THROTTLES[key] = { last: 0, timer: null, captured: null });
            if (now - state.last >= throttle) {
                state.last = now;
                notifyListeners(captured);
                return;
            }
            state.captured = captured;
            if (state.timer === null) {
                state.timer = setTimeout(function () {
                    state.timer = null;
                    state.last = Date.now();
                    var trailing = state.captured;
                    state.captured = null;
                    if (trailing) notifyListeners(trailing);
                }, throttle - (now - state.last));
            }
            return;
        }
        notifyListeners(captured);
    }

    function flushPendingWithin(rootEl) {
        Object.keys(PENDING_DEBOUNCE).forEach(function (key) {
            var pending = PENDING_DEBOUNCE[key];
            var el = pending.captured.element;
            if (!rootEl || !el || !rootEl.contains(el)) return;
            clearTimeout(pending.timer);
            delete PENDING_DEBOUNCE[key];
            notifyListeners(pending.captured);
        });
    }

    // ---- Loading states --------------------------------------------------
    //
    // While an action is in flight its component root carries aria-busy and
    // the part that fired it carries data-loading (style both in CSS). A
    // submitting form is held as well (below). Anything else is declared in
    // markup with the `ui-loading` grammar (after Symfony UX):
    //
    //   ui-loading="show"                          hidden until loading
    //   ui-loading="addAttribute(disabled)"        while loading
    //   ui-loading="action(save)|addClass(is-dim)" only while part `save` acts
    //   ui-loading="delay(300)|show"               only if it takes > 300ms
    //   ui-loading="action(form.submit)|hide addClass(a b)"   several directives;
    //                                       action()/delay() bind the directive they lead
    //
    // Effects: show, hide, addClass(c …), removeClass(c …), addAttribute(a),
    // removeAttribute(a). Each is undone when the action's answer arrives.
    var IN_FLIGHT = {};          // instanceId -> { count }
    var LOADING_EFFECTS = { show: 1, hide: 1, addClass: 1, removeClass: 1, addAttribute: 1, removeAttribute: 1 };
    var LOADING_ATTR_RE = /^(?!on)[a-z][a-z0-9-]*$/;
    var DEFAULT_LOADING_DELAY = 200;

    /** The one lookup of a component instance's root by its (safe) id. */
    function instanceRoot(instanceId) {
        if (typeof instanceId !== 'string' || !IDENTIFIER_RE.test(instanceId)) return null;
        return document.querySelector('[data-ui-component-instance-id="' + cssAttrEscape(instanceId) + '"]');
    }

    function isSubmitInFlight(instanceId) {
        if (isHeld(instanceId)) return true;
        return SUBMIT_WAITERS.some(function (w) { return w.captured.instanceId === instanceId; });
    }

    var SUBMIT_WAITERS = [];     // submits held until their fields answered

    function inFlightWithin(rootEl) {
        if (!rootEl) return false;
        // A file still on its way (upload-runtime) is the field's value to be.
        if (rootEl.querySelector('[data-ui-uploading]')) return true;
        return Object.keys(IN_FLIGHT).some(function (id) {
            var el = instanceRoot(id);
            return el !== null && rootEl.contains(el);
        });
    }

    document.addEventListener('ui-upload:end', function () {
        if (SUBMIT_WAITERS.length > 0) releaseSubmitWaiters();
    });

    function releaseSubmitWaiters() {
        var waiting = SUBMIT_WAITERS;
        SUBMIT_WAITERS = [];
        waiting.forEach(function (w) {
            if (w.rootEl.isConnected) sendTimed(w.captured, w.entry, w.rootEl);
        });
    }

    /** `ui-loading` value → [{ scope: {part, event}|null, delay, effect, arg }]. */
    function parseLoading(spec, effects) {
        effects = effects || LOADING_EFFECTS;
        var out = [];
        var tokens = String(spec || '').match(/(?:[^\s()|]+(?:\([^)]*\))?\|?)+/g) || [];
        for (var t = 0; t < tokens.length; t++) {
            var pieces = tokens[t].split('|');
            var directive = { scope: null, delay: 0, effect: null, arg: '' };
            for (var p = 0; p < pieces.length; p++) {
                var m = /^([A-Za-z]+)(?:\(([^)]*)\))?$/.exec(pieces[p]);
                if (!m) continue;
                var name = m[1];
                var arg = m[2] === undefined ? null : m[2].trim();
                if (name === 'action' && arg) {
                    var dot = arg.indexOf('.');
                    directive.scope = dot === -1 ? { part: arg, event: null } : { part: arg.slice(0, dot), event: arg.slice(dot + 1) };
                } else if (name === 'delay') {
                    directive.delay = arg === null ? DEFAULT_LOADING_DELAY : Math.max(0, parseInt(arg, 10) || 0);
                } else if (effects[name]) {
                    directive.effect = name;
                    directive.arg = arg || '';
                }
            }
            if (directive.effect !== null) out.push(directive);
        }
        return out;
    }

    function applyLoadingEffect(el, directive) {
        var arg = directive.arg;
        var names = arg.split(/\s+/).filter(Boolean);
        switch (directive.effect) {
            case 'show':
                el.hidden = false;
                return function () { el.hidden = true; };
            case 'hide':
                var wasHidden = el.hidden;
                el.hidden = true;
                return function () { el.hidden = wasHidden; };
            case 'addClass':
                var added = names.filter(function (c) { return !el.classList.contains(c); });
                added.forEach(function (c) { el.classList.add(c); });
                return function () { added.forEach(function (c) { el.classList.remove(c); }); };
            case 'removeClass':
                var removed = names.filter(function (c) { return el.classList.contains(c); });
                removed.forEach(function (c) { el.classList.remove(c); });
                return function () { removed.forEach(function (c) { el.classList.add(c); }); };
            case 'addAttribute':
                if (!LOADING_ATTR_RE.test(arg) || el.hasAttribute(arg)) return null;
                el.setAttribute(arg, '');
                return function () { el.removeAttribute(arg); };
            case 'removeAttribute':
                if (!LOADING_ATTR_RE.test(arg) || !el.hasAttribute(arg)) return null;
                var previous = el.getAttribute(arg);
                el.removeAttribute(arg);
                return function () { el.setAttribute(arg, previous); };
        }
        return null;
    }

    // A form takes no text, no press of a button and no second submit while one
    // is on its way, and after its answer until the patches that one announced
    // have come by the page's stream: one of them may empty the fields, and the
    // last one brings the form's next one-time token.
    var HELD = [];                // [{ instanceId, undo: of each lock, others: controls that are not locked }]
    var REST_OF_ANSWER_MS = 1500; // no longer than that: the stream may have broken

    function isHeld(instanceId) {
        return HELD.some(function (hold) { return hold.instanceId === instanceId; });
    }

    function holdForm(instanceId) {
        var hold = { instanceId: instanceId, undo: [], others: new WeakSet() };
        HELD.push(hold);
        // In the middle of an update its end does it: what is drawn until then would take the locks off.
        if (updating === 0) lockFields(hold, null);
        return hold;
    }

    function freeForm(hold) {
        if (HELD.indexOf(hold) === -1) return;
        HELD.splice(HELD.indexOf(hold), 1);
        unlockFields(hold);
        markBusy(hold.instanceId);
    }

    /** All but what is disabled anyway, and a list or a button the server has just put the focus on: a disabled one would lose it. */
    function lockFields(hold, focused) {
        markBusy(hold.instanceId);
        eachControl(hold.instanceId, function (ctl, lock) {
            if ((ctl[lock] && !isLocked(ctl, lock)) || (ctl === focused && lock === 'disabled')) hold.others.add(ctl);
            if (hold.others.has(ctl) || !lockControl(ctl, lock, hold)) return;
            hold.undo.push(function () { unlock(ctl, lock, hold); });
        });
    }

    /** What is disabled without a hold is spared by it for as long as it is that: the server may enable it with the next patch. */
    function unlockFields(hold) {
        hold.undo.splice(0).forEach(function (undo) { undo(); });
        eachControl(hold.instanceId, function (ctl, lock) { if (ctl[lock] && !isLocked(ctl, lock)) hold.others.delete(ctl); });
    }

    function eachControl(instanceId, visit) {
        var rootEl = instanceRoot(instanceId);
        if (!rootEl) return;
        Array.prototype.forEach.call(rootEl.querySelectorAll('input, textarea, select, button'), function (ctl) {
            visit(ctl, ctl.tagName === 'BUTTON' || ctl.type === 'submit' || ctl.tagName === 'SELECT' ? 'disabled' : 'readOnly');
        });
    }

    function markBusy(instanceId) {
        var rootEl = instanceRoot(instanceId);
        if (!rootEl) return;
        if (IN_FLIGHT[instanceId] || isHeld(instanceId)) rootEl.setAttribute('aria-busy', 'true');
        else rootEl.removeAttribute('aria-busy');
    }

    function beginLoading(captured) {
        var token = { instanceId: captured.instanceId, undo: [], timers: [] };
        var rootEl = instanceRoot(captured.instanceId);
        var state = IN_FLIGHT[captured.instanceId] || (IN_FLIGHT[captured.instanceId] = { count: 0 });
        state.count++;
        if (!rootEl) return token;

        markBusy(captured.instanceId);
        var triggers = [captured.element];
        // A form submit's own button shows it too (the event's submitter).
        if (captured.originalEvent && captured.originalEvent.submitter) triggers.push(captured.originalEvent.submitter);
        triggers.forEach(function (trigger) {
            if (!trigger || !trigger.setAttribute || trigger.hasAttribute('data-loading')) return;
            trigger.setAttribute('data-loading', '');
            token.undo.push(function () { trigger.removeAttribute('data-loading'); });
        });

        if (captured.event === 'submit') token.hold = holdForm(captured.instanceId);

        var declared = rootEl.matches('[ui-loading]') ? [rootEl] : [];
        var inside = rootEl.querySelectorAll('[ui-loading]');
        for (var d = 0; d < inside.length; d++) declared.push(inside[d]);
        declared.forEach(function (el) {
            parseLoading(el.getAttribute('ui-loading')).forEach(function (directive) {
                var scope = directive.scope;
                if (scope && isOtherRow(el, captured)) return;
                if (scope && (scope.part !== captured.part || (scope.event !== null && scope.event !== captured.event))) return;
                var run = function () {
                    var undo = applyLoadingEffect(el, directive);
                    if (undo) token.undo.push(undo);
                };
                if (directive.delay > 0) token.timers.push(setTimeout(run, directive.delay)); else run();
            });
        });
        token.rootEl = rootEl;
        return token;
    }

    function endLoading(token) {
        if (!token || token.ended) return;
        token.ended = true;
        token.timers.forEach(function (t) { clearTimeout(t); });
        for (var u = token.undo.length - 1; u >= 0; u--) {
            try { token.undo[u](); } catch (e) { /* a morphed-away element */ }
        }
        freeForm(token.hold);
        var state = IN_FLIGHT[token.instanceId];
        if (state && --state.count <= 0) delete IN_FLIGHT[token.instanceId];
        markBusy(token.instanceId);
        if (SUBMIT_WAITERS.length > 0) releaseSubmitWaiters();
    }

    // Optimistic UI — the answer an action expects, drawn the moment it fires,
    // declared in markup with the same grammar as ui-loading:
    //
    //   ui-optimistic="action(increment)|increment"     the count goes up now
    //   ui-optimistic="action(remove)|hide"              the row goes now
    //   ui-optimistic="action(star)|toggleAttribute(aria-pressed) addClass(is-on)"
    //
    // Effects: hide, text(v), increment(n), addClass(c …), removeClass(c …),
    // addAttribute(a), removeAttribute(a), toggleAttribute(a). The prediction
    // stands when the server accepts — its answer (a morph, a patch) then puts
    // the truth in place; when it refuses or cannot be reached, every effect is
    // undone and the visitor is told. The server stays the truth: nothing here
    // decides anything, it only draws early what the server is expected to say.
    var OPTIMISTIC_EFFECTS = { hide: 1, text: 1, increment: 1, addClass: 1, removeClass: 1, addAttribute: 1, removeAttribute: 1, toggleAttribute: 1 };

    function applyOptimisticEffect(el, directive) {
        var arg = directive.arg;
        switch (directive.effect) {
            case 'text':
                var previousText = el.textContent;
                el.textContent = arg;
                return function () { el.textContent = previousText; };
            case 'increment':
                var before = el.textContent;
                var current = parseFloat(String(before).replace(/[^0-9.+-]/g, ''));
                if (isNaN(current)) return null;
                var step = arg === '' ? 1 : parseFloat(arg);
                if (isNaN(step)) return null;
                el.textContent = String(current + step);
                return function () { el.textContent = before; };
            case 'toggleAttribute':
                if (!LOADING_ATTR_RE.test(arg)) return null;
                var had = el.hasAttribute(arg);
                var was = el.getAttribute(arg);
                if (had) el.removeAttribute(arg); else el.setAttribute(arg, '');
                return function () { if (had) el.setAttribute(arg, was); else el.removeAttribute(arg); };
        }
        return applyLoadingEffect(el, directive);
    }

    /** `action(remove)|hide` on a row: the row that fired goes, not every row with that part. */
    function isOtherRow(el, captured) {
        if (!captured.element || el.contains(captured.element)) return false;
        var part = '[data-ui-part="' + cssAttrEscape(captured.part) + '"]';
        return el.matches(part) || !!el.querySelector(part);
    }

    function beginOptimistic(captured) {
        var undo = [];
        var rootEl = instanceRoot(captured.instanceId);
        if (!rootEl) return undo;
        var declared = rootEl.matches('[ui-optimistic]') ? [rootEl] : [];
        var inside = rootEl.querySelectorAll('[ui-optimistic]');
        for (var d = 0; d < inside.length; d++) declared.push(inside[d]);
        declared.forEach(function (el) {
            parseLoading(el.getAttribute('ui-optimistic'), OPTIMISTIC_EFFECTS).forEach(function (directive) {
                var scope = directive.scope;
                if (scope && isOtherRow(el, captured)) return;
                if (scope && (scope.part !== captured.part || (scope.event !== null && scope.event !== captured.event))) return;
                var revert = applyOptimisticEffect(el, directive);
                if (revert) undo.push(revert);
            });
        });
        return undo;
    }

    /** What the page gives in its own language of what is said here (UiWords::PAGE): read when it is said, for a soft navigation brings another page's. */
    function pageWord(key, english) {
        return wordsOf(document.querySelector('meta[name="semitexa-ui-words"]'), 'content')(key, english);
    }

    /** The server refused or could not be reached: every prediction undone, and said so. */
    function rollBackOptimistic(undo, captured) {
        if (undo.length === 0) return;
        for (var u = undo.length - 1; u >= 0; u--) {
            try { undo[u](); } catch (e) { /* a morphed-away element */ }
        }
        var message = pageWord('not_done', 'That did not go through. Nothing was changed.');
        var toast = window.SemitexaUi && window.SemitexaUi.toast;
        if (typeof toast === 'function') {
            toast(message, { status: TOAST_STATUS.error || 'danger' });
        } else {
            emitTransportEvent('semitexa:ui-toast', { message: message, level: 'error' });
        }
        emitTransportEvent('semitexa:ui-optimistic:rolled-back', { captured: captured });
    }

    function hideIdleLoadingElements(rootEl, instanceId) {
        if (IN_FLIGHT[instanceId]) return;
        var els = rootEl.querySelectorAll('[ui-loading]');
        for (var i = 0; i < els.length; i++) {
            if (parseLoading(els[i].getAttribute('ui-loading')).some(function (d) { return d.effect === 'show'; })) {
                els[i].hidden = true;
            }
        }
    }

    // `show` elements start hidden: they appear only while loading.
    mount('[ui-loading]', {
        connect: function (el) {
            if (parseLoading(el.getAttribute('ui-loading')).some(function (d) { return d.effect === 'show'; })) {
                el.hidden = true;
            }
        }
    });

    function attachTransport(options) {
        if (typeof options !== 'object' || options === null) {
            options = { endpoint: DEFAULT_TRANSPORT_ENDPOINT };
        }
        var endpoint = typeof options.endpoint === 'string' && options.endpoint !== ''
            ? options.endpoint
            : DEFAULT_TRANSPORT_ENDPOINT;

        if (typeof fetch !== 'function') {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] transport.attach: fetch is not available; no network calls will fire.');
            }
            return function () {};
        }
        // Attaching twice is a no-op: a page that attaches by hand while the
        // runtime auto-attached would otherwise send every event twice (a
        // form's second submit then spends a consumed one-time token).
        for (var a = 0; a < attachedTransports.length; a++) {
            if (attachedTransports[a].endpoint === endpoint) return attachedTransports[a].detach;
        }

        var unsubscribe = onCapture(send);

        function send(captured) {
            // Per-attempt id. Generated CLIENT-SIDE for every captured
            // event so the server replay guard can deduplicate retries
            // (network races, double-click). The signed `ctx` is
            // intentionally reusable within its TTL — only the
            // (ctx, dispatchId) pair has to be unique.
            var dispatchId = generateDispatchId();

            // Build the wire body. ctx + dispatchId + payload. The
            // server forbids any of `dispatchId`/`requestId`/`eventId`
            // *inside* payload, so we keep them strictly at top level.
            //
            // Cross-field validation snapshot: when the captured field
            // lives inside a [data-ui-form-aggregate="1"] root, walk
            // sibling fields with `data-ui-field-name` markers and
            // include their current scalar input values as
            // `payload.form.values`. The server treats the snapshot as
            // UX-feedback input only — never authoritative state.
            // Outside a form, no snapshot is collected and no `form`
            // key appears on the wire.
            var payloadObj = { value: captured.value };
            var formSnapshot = collectFormValuesSnapshot(captured);
            if (formSnapshot !== null) {
                payloadObj.form = { values: formSnapshot };
            }

            // The canonical envelope HUG decodes (`UiEventEnvelope`).
            var body;
            var correlationId = generateCorrelationId();
            var semanticEvent = deriveSemanticEvent(captured);
            try {
                body = JSON.stringify(envelope({
                    eventId: dispatchId,
                    correlationId: correlationId,
                    semanticEvent: semanticEvent,
                    signedContext: captured.ctx,
                    payload: payloadObj
                }));
            } catch (encErr) {
                emitTransportEvent('semitexa:ui-event:failed', {
                    captured: captured,
                    dispatchId: dispatchId,
                    error: encErr,
                    phase: 'encode'
                });
                return;
            }

            var question = rememberAsked(captured, correlationId);
            emitTransportEvent('semitexa:ui-event:dispatching', {
                captured: captured,
                dispatchId: dispatchId,
                correlationId: correlationId,
                endpoint: endpoint
            });

            var loading = beginLoading(captured);
            var optimistic = beginOptimistic(captured);

            fetch(endpoint, {
                method: 'POST',
                credentials: 'same-origin',
                headers: withCsrf('POST', { 'Content-Type': 'application/json' }),
                body: body
            }).then(function (resp) {
                return resp.text().then(function (text) {
                    // The answer to THIS action ends its loading state.
                    endLoading(loading);
                    var parsed = null;
                    try { parsed = text ? JSON.parse(text) : null; } catch (parseErr) {
                        parsed = null;
                    }
                    // A refusal announces none; an error of the server, or of a gateway before it, says nothing of them.
                    answered(question, parsed && resp.status < 500 ? parsed.streamedPatchCount || 0 : Infinity);
                    if (loading.hold && streamHasMore(question, parsed)) {
                        question.hold = holdForm(question.by);
                        setTimeout(function () { freeForm(question.hold); }, REST_OF_ANSWER_MS);
                    }
                    if (resp.ok) {
                        emitTransportEvent('semitexa:ui-event:dispatched', {
                            captured: captured,
                            dispatchId: dispatchId,
                            correlationId: correlationId,
                            status: resp.status,
                            response: parsed
                        });
                        if (overtakenByReset(question)) return;
                        applyResponsePatches(parsed, captured);
                        // Client-local form-level aggregate. Reads the
                        // validation state the server already returned
                        // for the field and, if the field lives inside
                        // a [data-ui-form-aggregate="1"] root, refreshes
                        // the form-status text + ui-state attribute via
                        // synthetic patches that go through the SAME
                        // safe applier — no new mutation path.
                        try {
                            updateFormAggregate(parsed, captured);
                        } catch (aggErr) {
                            if (typeof console !== 'undefined' && console.warn) {
                                console.warn('[semitexa-ui] form aggregate failed', aggErr);
                            }
                        }
                    } else if (resp.status === 422 && contextExpired(parsed)) {
                        // A page left open past its contexts' TTL: redraw the
                        // component and send the action once more, or say
                        // it is out of date — never a click that does nothing.
                        rollBackOptimistic(optimistic, captured);
                        // Still busy while it is redrawn: a second submit
                        // waits for this one instead of racing it.
                        var holding = beginLoading(captured);
                        redrawExpired(captured).then(function (fresh) {
                            endLoading(holding);
                            if (fresh !== null) {
                                send(fresh);
                                return;
                            }
                            markStale(captured.instanceId);
                            emitTransportEvent('semitexa:ui-event:failed', {
                                captured: captured,
                                dispatchId: dispatchId,
                                status: resp.status,
                                response: parsed,
                                phase: 'expired'
                            });
                        });
                    } else {
                        rollBackOptimistic(optimistic, captured);
                        emitTransportEvent('semitexa:ui-event:failed', {
                            captured: captured,
                            dispatchId: dispatchId,
                            status: resp.status,
                            response: parsed,
                            phase: 'response'
                        });
                    }
                });
            }).catch(function (err) {
                endLoading(loading);
                answered(question, Infinity);
                rollBackOptimistic(optimistic, captured);
                emitTransportEvent('semitexa:ui-event:failed', {
                    captured: captured,
                    dispatchId: dispatchId,
                    error: err,
                    phase: 'network'
                });
            });
        }

        var entry = { endpoint: endpoint, unsubscribe: unsubscribe };
        entry.detach = function detach() {
            entry.unsubscribe();
            var idx = attachedTransports.indexOf(entry);
            if (idx >= 0) {
                attachedTransports.splice(idx, 1);
            }
        };
        attachedTransports.push(entry);
        return entry.detach;
    }

    // ---- Questions asked in a form -----------------------------------------
    //
    // A field's event, or the form's own, takes along what is typed in the
    // form (collectFormValuesSnapshot). So what the server draws in answer can
    // be just that, and not what it has: `captured.asked` is the question, `in`
    // the form's root.
    //
    // A person who leaves a field by pressing Reset asks what is wrong with
    // its value and takes the value back at once: the verdict on it is no
    // verdict on what the field holds when it comes, and is dropped.
    //
    // By the page's stream a patch says only which question it answers, so a
    // question is remembered until HUG has answered it and as many patches as
    // that answer announced have come by the stream, before it or after. One
    // whose patches never come (the stream broke) stays with the page.
    //
    // Where passing them on to the stream failed halfway, the answer brings
    // all of them itself, and the question is done as a whole then: those that
    // had come are not applied again, and one that comes later is a copy.
    var RESETS = new WeakMap(); // form -> how many times it was reset
    var ASKED = [];             // [{ id: correlationId, in: the root of its form, by: instance, form: a field's, resets, came: patches, of: how many, whole, done }], oldest first

    document.addEventListener('reset', function (ev) {
        RESETS.set(ev.target, resetsOf(ev.target) + 1);
    }, true);

    function resetsOf(form) {
        return (form && RESETS.get(form)) || 0;
    }

    /** One this page has not asked. */
    function askedElsewhere() {
        return { in: null, by: null, form: null, came: 0, of: null };
    }

    function rememberAsked(captured, correlationId) {
        var root = instanceRoot(captured.instanceId);
        var within = root && root.closest('[data-ui-form-aggregate="1"][data-ui-component-instance-id]');
        var form = within && captured.component === 'platform.field' && captured.element ? captured.element.closest('form') : null;
        captured.asked = { id: correlationId, in: within, by: captured.instanceId, form: form, resets: captured.resets, came: 0, of: null, whole: false, done: false };
        ASKED.push(captured.asked);

        return captured.asked;
    }

    /** HUG has answered it, or never will: the page's stream brings `streamed` patches, Infinity when nobody can say. */
    function answered(asked, streamed) {
        if (asked.of === null) asked.of = streamed;
        forgetTheDone();
    }

    /** The question a patch names that has just come by the stream. */
    function questionOf(correlationId) {
        var asked = ASKED.filter(function (one) { return one.id === correlationId; })[0] || askedElsewhere();
        asked.came++;
        forgetTheDone();
        return asked;
    }

    function forgetTheDone() {
        ASKED = ASKED.filter(function (asked) {
            var more = asked.of === null || asked.came < asked.of;
            asked.done = asked.whole || !more;
            return more;
        });
    }

    /** Whether patches this answer announced have yet to come. One that brings its patches itself waits for no copy. */
    function streamHasMore(asked, response) {
        return !asked.done && asked.of !== Infinity && !(isArray(response.patches) && response.patches.length > 0);
    }

    function overtakenByReset(asked) {
        return asked.form !== null && asked.resets !== resetsOf(asked.form);
    }

    // ---- Expired event contexts --------------------------------------------
    //
    // HUG names an authentic context whose TTL ran out apart from a forged one.
    // The component's root carries a refresh token (`data-ui-refresh`, signed
    // for a day): sent through HUG like any event, it answers with the
    // component drawn again — a morph, so fresh contexts — and the action goes
    // once more with its new context. One that its props alone do not draw (a
    // form with its fields, a grid with its rows) gets its manifest signed
    // again instead, and is left as it is. Once only: a second expiry, a missing
    // token or a refused redraw marks the component stale with a reload.
    var CONTEXT_EXPIRED = 'Signed context expired.';

    function contextExpired(parsed) {
        var errors = parsed && parsed.context && parsed.context.errors;
        return !!errors && isArray(errors.signedContext) && errors.signedContext.indexOf(CONTEXT_EXPIRED) !== -1;
    }

    // One redraw per instance at a time: every action that expired on it
    // waits for the same one, then finds its own fresh context.
    var REDRAWS = {};
    // Instances being redrawn keep what the visitor typed: the redraw comes
    // from the props the component was first drawn with.
    var KEEP_VALUES = {};

    function redrawExpired(captured) {
        if (captured.refreshed === true) return Promise.resolve(null);
        var id = captured.instanceId;
        if (!REDRAWS[id]) {
            REDRAWS[id] = requestRedraw(captured).then(function (waitMs) {
                delete REDRAWS[id];
                return waitMs;
            });
        }
        return REDRAWS[id].then(function (waitMs) {
            return waitMs === null ? null : freshContext(captured, waitMs);
        }).then(function (entry) {
            if (!REDRAWS[id]) delete KEEP_VALUES[id];
            if (entry === null) return null;
            var fresh = {};
            for (var key in captured) {
                if (Object.prototype.hasOwnProperty.call(captured, key)) fresh[key] = captured[key];
            }
            fresh.ctx = entry.ctx;
            fresh.refreshed = true;
            return fresh;
        });
    }

    /** Resolves to how long to wait for the redrawn manifest, or null when there is none. */
    function requestRedraw(captured) {
        var root = instanceRoot(captured.instanceId);
        var token = root ? root.getAttribute('data-ui-refresh') : null;
        if (!token) return Promise.resolve(null);
        KEEP_VALUES[captured.instanceId] = true;
        return hug(envelope({
            eventId: generateDispatchId(),
            correlationId: generateCorrelationId(),
            semanticEvent: (captured.component || 'platform.ui') + '.refresh',
            signedContext: token,
            payload: {}
        })).then(function (answer) {
            if (!answer.ok || !answer.data) return null;
            var refresh = { instanceId: captured.instanceId, source: 'refresh' };
            // Announced like any answer: a morph streamed to the page's KISS
            // session is drained by the same listener.
            emitTransportEvent('semitexa:ui-event:dispatched', { captured: refresh, status: answer.status, response: answer.data });
            applyResponsePatches(answer.data, refresh);
            // On a page with a KISS stream the morph arrives on it, not in
            // this answer: wait for the redrawn manifest.
            return answer.data.streamedPatchCount > 0 ? REDRAW_WAIT_MS : 0;
        }).catch(function () { return null; });
    }

    var REDRAW_WAIT_MS = 5000;

    function freshContext(captured, waitMs) {
        return new Promise(function (resolve) {
            var deadline = Date.now() + waitMs;
            (function look() {
                var entry = contextFor(captured.instanceId, captured.part, captured.event);
                if (entry !== null && entry.ctx !== captured.ctx) return resolve(entry);
                if (Date.now() >= deadline) return resolve(null);
                setTimeout(look, 50);
            })();
        });
    }

    function contextFor(instanceId, part, event) {
        for (var i = parsedManifests.length - 1; i >= 0; i--) {
            var payload = parsedManifests[i].payload;
            if (payload.i !== instanceId) continue;
            for (var j = 0; j < payload.events.length; j++) {
                if (payload.events[j].p === part && payload.events[j].e === event) return payload.events[j];
            }
        }
        return null;
    }

    // Roots that cannot hold a notice (a table row, a control) get it before
    // the nearest element that can.
    var NOTICE_UNSAFE_ROOT = /^(TR|TD|TH|THEAD|TBODY|TFOOT|INPUT|SELECT|TEXTAREA|BUTTON|IMG)$/;

    function markStale(instanceId) {
        var root = instanceRoot(instanceId);
        if (!root || root.hasAttribute('data-ui-stale')) return;
        root.setAttribute('data-ui-stale', '');
        var notice = document.createElement('p');
        notice.className = 'ui-stale-notice';
        notice.setAttribute('role', 'status');
        notice.setAttribute('data-ui-stale-notice', '');
        notice.appendChild(document.createTextNode(pageWord('stale', 'This part of the page is out of date.') + ' '));
        var reload = document.createElement('button');
        reload.type = 'button';
        reload.textContent = pageWord('reload', 'Reload');
        reload.addEventListener('click', function () { window.location.reload(); });
        notice.appendChild(reload);
        if (NOTICE_UNSAFE_ROOT.test(root.nodeName)) {
            var host = root.closest('table') || root;
            host.parentNode.insertBefore(notice, host);
        } else {
            root.insertBefore(notice, root.firstChild);
        }
        emitTransportEvent('semitexa:ui-component:stale', { instanceId: instanceId });
    }

    function emitTransportEvent(name, detail) {
        try {
            document.dispatchEvent(new CustomEvent(name, {
                detail: detail,
                bubbles: false,
                cancelable: false
            }));
        } catch (err) {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] transport CustomEvent dispatch failed', err);
            }
        }
    }

    /**
     * Safe response-patch applier.
     *
     * Server may include a `patches` array on a successful dispatch:
     *   { op, target: { instance, part?, name? }, value?, attribute? }
     *
     * The applier:
     *   - rejects anything that is not a plain object;
     *   - rejects ops outside the small allow-list;
     *   - finds the component root by data-ui-component-instance-id;
     *   - finds the patch target *inside* that root by data-ui-part /
     *     data-ui-patch-target (NEVER by an arbitrary selector);
     *   - parses server-rendered HTML only through an inert <template>,
     *     never `eval`s, never executes scripts;
     *   - emits semitexa:ui-patch:applied / :failed lifecycle events per
     *     patch — one failed patch never breaks the rest of the batch.
     */
    // The one UI effect vocabulary (UiResponsePatch). The same list arrives on
    // a HUG reply and as KISS `ui.patch` pushes. HTML ops carry server-rendered
    // markup (a component re-render or a handler's Twig fragment) and are
    // parsed through an inert <template>, so no script in it ever runs.
    var ALLOWED_PATCH_OPS = {
        setText: true, setValue: true, setAttribute: true,
        morph: true, replace: true, append: true, prepend: true,
        remove: true, focus: true, redirect: true, toast: true, dispatch: true,
        reset: true, open: true, close: true, url: true
    };
    var TOAST_STATUS = { info: 'info', success: 'success', warning: 'warning', error: 'danger' };
    var DISPATCH_EVENT_RE = /^[a-z][a-z0-9]*(?:[:.-][a-z0-9]+)*$/;
    var ALLOWED_PATCH_ATTRIBUTES = {
        'aria-invalid': true,
        'aria-describedby': true,
        'data-state': true,
        'ui-state': true
    };
    var IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

    function applyResponsePatches(response, captured) {
        if (!response || typeof response !== 'object') return;
        var patches = response.patches;
        if (!isArray(patches) || patches.length === 0) return;

        // The first of them may have come by the stream already, and one that comes by it from now on is a copy.
        var asked = captured.asked || askedElsewhere();
        asked.whole = true;
        for (var i = asked.came; i < patches.length; i++) {
            applyOnePatch(patches[i], captured, i);
        }
    }

    /**
     * Told before and after whatever the server changes in the page that can
     * reach a field, a patch or a component drawn again, so that whoever keeps
     * a state of its own about it can compare (js/form-runtime.js). `captured`
     * is the question it answers, if any; `keptValues`: drawn again from the
     * props of its first draw, with what the visitor typed left in it; `patch`
     * is what was asked for, if it was one.
     *
     * A form that is held is let go for it: what the server draws disabled is
     * disabled, and who compares reads every field. Any other lock on a control
     * is lifted while it is changed, for the same reason.
     */
    var updating = 0; // one may be done inside of another

    function updatePage(captured, keptValues, update, patch) {
        var detail = { captured: captured, keptValues: keptValues, patch: patch };
        var had = document.activeElement;
        if (updating++ === 0) HELD.forEach(unlockFields);
        emitTransportEvent('semitexa:ui-update:before', detail);
        try {
            withoutLocks(update);
        } finally {
            emitTransportEvent('semitexa:ui-update:after', detail);
            var focused = document.activeElement === had ? null : document.activeElement;
            if (--updating === 0) HELD.forEach(function (hold) { lockFields(hold, focused); });
        }
    }

    function isArray(v) {
        return Array.isArray ? Array.isArray(v) : Object.prototype.toString.call(v) === '[object Array]';
    }

    function failPatch(patch, captured, index, reason) {
        emitTransportEvent('semitexa:ui-patch:failed', {
            patch: patch,
            captured: captured,
            index: index,
            reason: reason
        });
    }

    function applyOnePatch(patch, captured, index) {
        var op = patch ? patch.op : null;
        // A verdict on a field is no change of what is in it, and an answer has a few of them for each.
        if (op === 'setText' || op === 'setAttribute') return applyPatch(patch, captured, index);
        var redrawn = op === 'morph' && patch.target ? patch.target.instance : null;
        updatePage(captured, KEEP_VALUES[redrawn] === true, function () { applyPatch(patch, captured, index); }, patch);
    }

    function applyPatch(patch, captured, index) {
        if (!patch || typeof patch !== 'object') {
            return failPatch(patch, captured, index, 'patch_not_object');
        }
        var op = patch.op;
        if (typeof op !== 'string' || !ALLOWED_PATCH_OPS[op]) {
            return failPatch(patch, captured, index, 'invalid_op');
        }
        var target = patch.target;
        if (!target || typeof target !== 'object') {
            return failPatch(patch, captured, index, 'invalid_target');
        }
        var instanceId = target.instance;
        if (typeof instanceId !== 'string' || !IDENTIFIER_RE.test(instanceId)) {
            return failPatch(patch, captured, index, 'invalid_target_instance');
        }
        var rootEl = document.querySelector(
            '[data-ui-component-instance-id="' + cssAttrEscape(instanceId) + '"]'
        );
        if (!rootEl) {
            return failPatch(patch, captured, index, 'root_not_found');
        }
        // Defense in depth: the server already pins every patch to the signed
        // instance or to an instance it signed alongside (a form's fields). The
        // client accepts the instance that sent the event and anything rendered
        // INSIDE it — a form answering for its own fields — never a stranger.
        if (captured && captured.instanceId && captured.instanceId !== instanceId) {
            var senderEl = instanceRoot(captured.instanceId);
            if (!senderEl || !senderEl.contains(rootEl)) {
                return failPatch(patch, captured, index, 'target_instance_mismatch');
            }
        }

        // Page-level effects: they act from the instance, not on a part of it.
        if (op === 'redirect' || op === 'toast' || op === 'dispatch' || op === 'morph' || op === 'url') {
            if (!applyInstanceEffect(op, patch, rootEl)) {
                return failPatch(patch, captured, index, 'invalid_' + op);
            }
            emitTransportEvent('semitexa:ui-patch:applied', { patch: patch, captured: captured, index: index });
            return;
        }

        var el = resolveTargetElement(rootEl, target, patch, captured, index);
        if (!el) return; // failPatch already emitted by resolveTargetElement

        switch (op) {
            case 'replace':
            case 'append':
            case 'prepend':
                var fragment = parseHtml(patch.value);
                if (fragment === null) {
                    return failPatch(patch, captured, index, 'invalid_html');
                }
                if (op === 'replace') {
                    el.replaceWith(fragment);
                    // A replaced event manifest (a form re-armed after a
                    // submit) must serve the very next event.
                    scan(document);
                } else if (op === 'append') {
                    el.appendChild(fragment);
                } else {
                    el.insertBefore(fragment, el.firstChild);
                }
                break;
            case 'remove':
                el.remove();
                break;
            case 'focus':
                if (typeof el.focus === 'function') el.focus();
                break;
            case 'reset':
                if (typeof el.reset !== 'function') {
                    return failPatch(patch, captured, index, 'target_not_a_form');
                }
                el.reset();
                break;
            case 'open':
            case 'close':
                // The instance itself is not an overlay: it means the overlay
                // the instance sits in (close the modal around a saved form).
                var overlay = el === rootEl && !overlayApi(el) ? closestOverlay(el.parentElement) : el;
                if (!overlay || !toggleOverlay(overlay, op === 'open')) {
                    return failPatch(patch, captured, index, 'target_not_an_overlay');
                }
                break;
            case 'setText':
                var write = function () { el.textContent = patch.value == null ? '' : String(patch.value); };
                // This text is no verdict: a textarea has it as its value, and fields that stand there give way to it.
                if (el.matches('textarea') || el.querySelector('input, select, textarea')) updatePage(captured, false, write);
                else write();
                break;
            case 'setValue':
                if (!('value' in el)) {
                    return failPatch(patch, captured, index, 'target_has_no_value');
                }
                try { el.value = patch.value == null ? '' : String(patch.value); }
                catch (e) { return failPatch(patch, captured, index, 'set_value_failed'); }
                break;
            case 'setAttribute':
                var attr = patch.attribute;
                if (typeof attr !== 'string' || !ALLOWED_PATCH_ATTRIBUTES[attr]) {
                    return failPatch(patch, captured, index, 'invalid_attribute');
                }
                if (patch.value == null) {
                    el.removeAttribute(attr);
                } else {
                    el.setAttribute(attr, String(patch.value));
                }
                break;
            default:
                return failPatch(patch, captured, index, 'invalid_op');
        }

        emitTransportEvent('semitexa:ui-patch:applied', {
            patch: patch,
            captured: captured,
            index: index
        });
    }

    // ---- URL state (url effect) ------------------------------------------
    // A component's #[UiUrl] props changed: set / drop those query parameters
    // of the page's own address. On a shell page the navigation layer records
    // it (so Back is a page move it understands); elsewhere a Back to an entry
    // this pushed reloads, and the server restores the props from the URL.
    var URL_KEY_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
    var urlStatePushed = false;

    function applyUrlState(params, push) {
        if (!params || typeof params !== 'object') return false;
        var url = new URL(window.location.href);
        var keys = Object.keys(params);
        if (keys.length === 0) return false;
        for (var k = 0; k < keys.length; k++) {
            var value = params[keys[k]];
            if (!URL_KEY_RE.test(keys[k]) || (value !== null && typeof value !== 'string')) return false;
            if (value === null) url.searchParams.delete(keys[k]); else url.searchParams.set(keys[k], value);
        }
        var target = url.pathname + url.search + url.hash;
        if (target === window.location.pathname + window.location.search + window.location.hash) return true;
        var nav = window.SemitexaNavigation;
        if (nav && typeof nav.recordUrl === 'function' && nav.isShellPage()) {
            nav.recordUrl(target, { replace: !push });
            return true;
        }
        if (push) {
            window.history.pushState({ semitexaUrlState: true }, '', target);
            if (!urlStatePushed) {
                urlStatePushed = true;
                window.addEventListener('popstate', function () { window.location.reload(); });
            }
        } else {
            window.history.replaceState(window.history.state, '', target);
        }
        return true;
    }

    // ---- Overlays (open / close effects) ---------------------------------
    // An overlay is an element carrying a togglable behavior (modal, offcanvas
    // — their open()/close() keep scroll-lock, transitions and events), else a
    // native <dialog>.
    var OVERLAY_ALIASES = ['modal', 'offcanvas'];

    function overlayApi(el) {
        var behaviors = window.SemitexaUi && window.SemitexaUi.behaviors;
        if (behaviors && typeof behaviors.instance === 'function') {
            for (var a = 0; a < OVERLAY_ALIASES.length; a++) {
                var inst = behaviors.instance(el, OVERLAY_ALIASES[a]);
                if (inst && inst.api && typeof inst.api.open === 'function' && typeof inst.api.close === 'function') return inst.api;
            }
        }
        if (el.tagName === 'DIALOG' && typeof el.close === 'function') {
            return {
                open: function () { if (!el.open) el.showModal(); },
                close: function () { if (el.open) el.close(); }
            };
        }
        return null;
    }

    function closestOverlay(el) {
        for (var node = el; node && node.nodeType === 1; node = node.parentElement) {
            if (overlayApi(node)) return node;
        }
        return null;
    }

    function toggleOverlay(el, open) {
        var overlay = overlayApi(el);
        if (!overlay) return false;
        if (open) overlay.open(); else overlay.close();
        return true;
    }

    /** Server-rendered HTML → a fragment, through an inert <template>. */
    function parseHtml(html) {
        if (typeof html !== 'string' || typeof document.createElement !== 'function') return null;
        var tpl = document.createElement('template');
        tpl.innerHTML = html;
        return tpl.content;
    }

    function applyInstanceEffect(op, patch, rootEl) {
        var args = patch.args && typeof patch.args === 'object' ? patch.args : {};
        switch (op) {
            case 'morph':
                var fragment = parseHtml(patch.value);
                var next = fragment ? fragment.firstElementChild : null;
                if (!next) return false;
                morphKeepsValues = KEEP_VALUES[patch.target.instance] === true;
                try {
                    morphElement(rootEl, next);
                } finally {
                    morphKeepsValues = false;
                }
                // Runtime-owned state the server HTML does not carry: `show`
                // loading elements are hidden again unless an action is still
                // in flight on this instance.
                hideIdleLoadingElements(rootEl, patch.target.instance);
                // Pick up the re-rendered manifest now, not on the observer's
                // next tick: the very next click must use the new contexts.
                scan(document);
                return true;
            case 'redirect':
                var path = patch.value;
                if (typeof path !== 'string' || path.charAt(0) !== '/' || path.charAt(1) === '/') return false;
                if (args.replace === true) window.location.replace(path); else window.location.assign(path);
                return true;
            case 'toast':
                if (typeof patch.value !== 'string' || patch.value === '') return false;
                var toast = window.SemitexaUi && window.SemitexaUi.toast;
                var opts = { status: TOAST_STATUS[args.level] || 'info' };
                if (typeof args.title === 'string') opts.title = args.title;
                if (typeof toast === 'function') {
                    toast(patch.value, opts);
                } else {
                    emitTransportEvent('semitexa:ui-toast', { message: patch.value, level: args.level || 'info', title: opts.title });
                }
                return true;
            case 'url':
                return applyUrlState(args.params, args.history === 'push');
            case 'dispatch':
                if (typeof patch.value !== 'string' || !DISPATCH_EVENT_RE.test(patch.value)) return false;
                rootEl.dispatchEvent(new CustomEvent(patch.value, { bubbles: true, detail: args.detail || {} }));
                return true;
        }
        return false;
    }

    /**
     * Morph `from` into `to` in place: attributes synced, children matched by
     * id, data-key or data-ui-part (else by position), so focus, caret and the
     * value a user is typing survive a re-render of the component around them.
     * Rows that can be added or removed need data-key: a repeated part is only
     * paired by its position, so a draft would land on the row after it.
     */
    // Set while an expired component is redrawn: the controls keep what the
    // visitor typed rather than the values it was first drawn with.
    var morphKeepsValues = false;
    var morphIsMoving = false;

    function morphElement(from, to) {
        if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
            from.replaceWith(to.cloneNode(true));
            return;
        }
        if (from.nodeType === 3 || from.nodeType === 8) {
            if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
            return;
        }
        if (from.nodeType !== 1) return;
        if (from.nodeName === 'SCRIPT') {
            // A script (an event manifest) is swapped whole, so it is a new
            // node the runtime scans — never edited in place.
            from.replaceWith(to.cloneNode(true));
            return;
        }
        // An upload is the visitor's as well: its ticket, the name of its file,
        // one on its way. Only the context to send the next one with is new.
        // Another field in its place takes none of it: the server gives a
        // ticket to the field it was made for.
        if (morphKeepsValues && from.hasAttribute('data-ui-upload-root') && to.hasAttribute('data-ui-upload-root')) {
            if (isSameUpload(from, to)) {
                syncAttributes(from.querySelector('input[type="file"]'), to.querySelector('input[type="file"]'));
                return;
            }
            // Whole: with the file input goes the upload that was on its way,
            // and a submit that waited for it goes on (upload-runtime).
            from.replaceWith(to.cloneNode(true));
            return;
        }
        syncAttributes(from, to);
        if (!morphKeepsValues && 'value' in from && (from.nodeName === 'INPUT' || from.nodeName === 'TEXTAREA' || from.nodeName === 'SELECT')) {
            if (from !== document.activeElement && from.value !== to.value) from.value = to.value;
            if (from.nodeName === 'INPUT' && from.checked !== to.checked) from.checked = to.checked;
        }
        morphChildren(from, to);
    }

    /**
     * The upload field of the same name in the same instance. The component that
     * is drawn again keeps its id, and one inside it that the template did not
     * name gets another at every drawing: there the name alone says it, and no
     * component is compared.
     */
    function isSameUpload(from, to) {
        var made = /^uci_[0-9a-f]{16}$/;
        var was = from.getAttribute('data-ui-upload-root');
        var is = to.getAttribute('data-ui-upload-root');
        if (was !== is && !(made.test(was) && made.test(is))) return false;

        return from.querySelector('[data-ui-part="input"]').name === to.querySelector('[data-ui-part="input"]').name;
    }

    // State the browser owns, not the server HTML: whether a <dialog> or
    // <details> is open, and an overlay behavior's `sx-open` class. A re-render
    // of a component around an open modal must not shut it.
    var RUNTIME_OPEN_NODES = { DIALOG: true, DETAILS: true };

    function syncAttributes(from, to) {
        var i;
        var keepOpen = RUNTIME_OPEN_NODES[from.nodeName] === true;
        var wasShown = from.classList && from.classList.contains('sx-open');
        for (i = from.attributes.length - 1; i >= 0; i--) {
            var name = from.attributes[i].name;
            if (keepOpen && name === 'open') continue;
            if (!to.hasAttribute(name)) from.removeAttribute(name);
        }
        for (i = 0; i < to.attributes.length; i++) {
            var attr = to.attributes[i];
            if (keepOpen && attr.name === 'open') continue;
            if (from.getAttribute(attr.name) !== attr.value) from.setAttribute(attr.name, attr.value);
        }
        if (wasShown) from.classList.add('sx-open');
    }

    function morphKey(node) {
        if (!node || node.nodeType !== 1) return null;
        return node.getAttribute('id') ? '#' + node.getAttribute('id')
            : node.getAttribute('data-key') ? 'key:' + node.getAttribute('data-key')
            : node.getAttribute('data-ui-part') ? 'part:' + node.getAttribute('data-ui-part')
            : null;
    }

    function isBlankText(node) {
        return node.nodeType === 3 && node.nodeValue.trim() === '';
    }

    // A move without moveBefore() resets what a control remembers of its edit:
    // in Safari the blur after it fired no change, and the visitor's text never
    // reached the server. So the change is owed from here, and paid on blur
    // unless the browser fired its own first.
    var focused = { control: null, value: null };
    var owedChangeOn = null;
    document.addEventListener('focusin', function (ev) {
        if (!morphIsMoving) focused = { control: ev.target, value: ev.target.value };
    }, true);
    // Enter in a field or a pick in a select already paid: nothing is owed for it.
    document.addEventListener('change', function (ev) {
        if (ev.target === focused.control) focused.value = ev.target.value;
    }, true);

    function oweChange(control) {
        var started = focused.value;
        // Focused before this runtime loaded: its first value is unknown, and a
        // change nobody made must not reach a handler.
        if (focused.control !== control || typeof control.value !== 'string'
            || control.value === started || owedChangeOn === control) return;
        owedChangeOn = control;
        function settle(ev) {
            if (morphIsMoving && ev.type === 'blur') return;
            control.removeEventListener('change', settle, true);
            control.removeEventListener('blur', settle, true);
            owedChangeOn = null;
            if (ev.type === 'blur' && control.value !== started) {
                control.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }
        control.addEventListener('change', settle, true);
        control.addEventListener('blur', settle, true);
    }

    // Moving a node takes the focus off anything inside it. moveBefore() keeps
    // it and fires nothing; handing it back by hand fires blur and focus, which
    // must not reach a #[UiOn] handler as if the visitor had done it.
    function moveKeepingFocus(parent, node, before) {
        if (typeof parent.moveBefore === 'function' && parent.isConnected) {
            parent.moveBefore(node, before);
            return;
        }
        var held = node.contains(document.activeElement) ? document.activeElement : null;
        if (held) oweChange(held);
        morphIsMoving = true;
        try {
            parent.insertBefore(node, before);
            if (held && document.activeElement !== held) held.focus();
        } finally {
            morphIsMoving = false;
        }
    }

    function morphChildren(from, to) {
        // A list per key: rows repeat a part, and keeping only the last of them
        // replaced the others, taking the focus with them.
        var keyed = {};
        var child;
        for (child = from.firstChild; child; child = child.nextSibling) {
            var key = morphKey(child);
            if (key !== null) (keyed[key] = keyed[key] || []).push(child);
        }
        // What the new markup no longer holds goes first, so the rows after it
        // stay where they are instead of being moved past it.
        var wanted = {};
        for (child = to.firstChild; child; child = child.nextSibling) {
            var wantedKey = morphKey(child);
            if (wantedKey !== null) wanted[wantedKey] = true;
        }
        Object.keys(keyed).forEach(function (gone) {
            if (wanted[gone]) return;
            keyed[gone].forEach(function (node) { from.removeChild(node); });
            delete keyed[gone];
        });
        var cursor = from.firstChild;
        var nextNew;
        for (var neu = to.firstChild; neu; neu = nextNew) {
            nextNew = neu.nextSibling;
            var neuKey = morphKey(neu);
            var match = neuKey !== null && keyed[neuKey] && keyed[neuKey].length > 0 ? keyed[neuKey].shift() : null;
            if (match === null && cursor && morphKey(cursor) === null
                && cursor.nodeType === neu.nodeType && cursor.nodeName === neu.nodeName) {
                match = cursor;
            }
            if (match !== null) {
                while (cursor && cursor !== match && isBlankText(cursor)) {
                    var blank = cursor;
                    cursor = cursor.nextSibling;
                    from.removeChild(blank);
                }
                if (match !== cursor) moveKeepingFocus(from, match, cursor);
                else cursor = cursor.nextSibling;
                morphElement(match, neu);
            } else {
                from.insertBefore(neu.cloneNode(true), cursor);
            }
        }
        while (cursor) {
            var rest = cursor.nextSibling;
            from.removeChild(cursor);
            cursor = rest;
        }
    }

    function resolveTargetElement(rootEl, target, patch, captured, index) {
        var part = target.part;
        var name = target.name;
        if (part != null) {
            if (typeof part !== 'string' || !IDENTIFIER_RE.test(part)) {
                failPatch(patch, captured, index, 'invalid_target_part');
                return null;
            }
            // A patch answers the row it came from, not the first with that name.
            var ownRow = captured && captured.part === part && captured.element ? captured.element : null;
            var fired = ownRow && rootEl.contains(ownRow) ? ownRow : null;
            // Its row is gone: another row is not what this answer was about.
            var partEl = fired || (ownRow && captured.repeated ? null : rootEl.querySelector(
                '[data-ui-part="' + cssAttrEscape(part) + '"]'
            ));
            if (!partEl) {
                failPatch(patch, captured, index, 'target_not_found');
                return null;
            }
            return partEl;
        }
        if (name != null) {
            if (typeof name !== 'string' || !IDENTIFIER_RE.test(name)) {
                failPatch(patch, captured, index, 'invalid_target_name');
                return null;
            }
            // The instance's own target first: a form and the fields nested
            // in it can carry the same name (every event manifest does).
            var named = rootEl.querySelectorAll(
                '[data-ui-patch-target="' + cssAttrEscape(name) + '"]'
            );
            var namedEl = named[0] || null;
            for (var n = 0; n < named.length; n++) {
                if (named[n].closest('[data-ui-component-instance-id]') === rootEl) { namedEl = named[n]; break; }
            }
            if (!namedEl) {
                failPatch(patch, captured, index, 'target_not_found');
                return null;
            }
            return namedEl;
        }
        return rootEl;
    }

    function cssAttrEscape(value) {
        // value is already constrained to /^[A-Za-z_][A-Za-z0-9_-]*$/, so
        // there are no special CSS characters to escape. Defensive
        // double-quote escape only.
        return String(value).replace(/"/g, '\\"');
    }

    /**
     * Cross-field validation snapshot collector.
     *
     * When the captured field lives inside a
     * [data-ui-form-aggregate="1"] root, walk every descendant field
     * that exposes a safe `data-ui-field-name` marker and pull its
     * current input value. Returns a plain object
     * `{<fieldName>: <scalarValue>}` ready to be embedded as
     * `payload.form.values`, or `null` when the field is not inside a
     * form (so the wire body stays unchanged for standalone fields).
     *
     * Hard constraints — must hold every time:
     *
     *   - Keys MUST match the safe-identifier shape
     *     `[A-Za-z_][A-Za-z0-9_-]*`. We re-validate at the client
     *     even though the template already filters, so a hostile or
     *     hand-injected `data-ui-field-name` attribute does NOT
     *     leak onto the wire. Same shape the server's
     *     UiFormPayloadSnapshot enforces.
     *   - Values are read off the field's `[data-ui-part="input"]`
     *     element through its `.value` property — same primitive
     *     surface the capture path already reads. No DOM traversal
     *     beyond the closest input part, no `innerText`, no
     *     `dataset` mining.
     *   - We collect ONLY values. Never rule specs, never config,
     *     never component / part / event identity, never selectors,
     *     never anything else that could be interpreted as routing.
     *   - The snapshot is scoped to the enclosing form root; fields
     *     outside that root are ignored. No cross-form bleed-through.
     *
     * The runtime never *evaluates* a rule against the collected
     * snapshot. Validation runs server-side; the snapshot is sent so
     * cross-field rules can produce a coherent UX message as the
     * user types.
     */
    var FIELD_NAME_SAFE_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

    function collectFormValuesSnapshot(captured) {
        if (!captured || typeof captured.instanceId !== 'string') {
            return null;
        }
        var instanceEl = document.querySelector(
            '[data-ui-component-instance-id="' + cssAttrEscape(captured.instanceId) + '"]'
        );
        if (!instanceEl) {
            return null;
        }
        // The captured instance can be EITHER a field (resolve the
        // enclosing form-aggregate root by walking up from its
        // parent) OR the form root itself (when the dispatch is a
        // form.submit). Both produce the same downstream behaviour:
        // walk every descendant carrying a safe data-ui-field-name.
        var formRoot;
        if (instanceEl.matches && instanceEl.matches(
            '[data-ui-form-aggregate="1"][data-ui-component-instance-id]'
        )) {
            formRoot = instanceEl;
        } else if (instanceEl.parentNode && instanceEl.parentNode.closest) {
            formRoot = instanceEl.parentNode.closest(
                '[data-ui-form-aggregate="1"][data-ui-component-instance-id]'
            );
        } else {
            formRoot = null;
        }
        if (!formRoot) {
            return null;
        }

        return formValues(formRoot);
    }

    /** The current value of every named field in a form: what a submit sends. */
    function formValues(formRoot) {
        var snapshot = {};
        var fields = formRoot.querySelectorAll('[data-ui-field-name]');
        for (var i = 0; i < fields.length; i++) {
            var fieldEl = fields[i];
            var name = fieldEl.getAttribute('data-ui-field-name');
            if (typeof name !== 'string' || !FIELD_NAME_SAFE_RE.test(name)) {
                continue;
            }
            // The field's input part — any control kind (readControlValue).
            var inputEl = fieldEl.querySelector('[data-ui-part="input"]');
            if (!inputEl) {
                continue;
            }
            var rawValue = readControlValue(inputEl);
            if (rawValue === null || rawValue === undefined) {
                snapshot[name] = null;
                continue;
            }
            // Scalars, or a flat list of strings (multi-select, checkbox
            // group) — never an object.
            if (Array.isArray(rawValue)) {
                snapshot[name] = rawValue.filter(function (v) { return typeof v === 'string'; });
                continue;
            }
            if (typeof rawValue !== 'string' && typeof rawValue !== 'number' &&
                typeof rawValue !== 'boolean'
            ) {
                continue;
            }
            snapshot[name] = rawValue;
        }
        return snapshot;
    }

    /**
     * Client-local form-level aggregation.
     *
     * Records per-field validation state returned by the server and
     * derives a single status line + a ui-state attribute on the
     * enclosing form root. The form root is the nearest ancestor
     * matching [data-ui-form-aggregate="1"][data-ui-component-instance-id]
     * — typically the FormComponent shell. The walker only ascends
     * within the DOM; it never crosses iframes / shadow roots / forms
     * the field is not actually inside.
     *
     * Field state shape (per form, per field key):
     *   { state: 'valid' | 'invalid', message: string | null }
     *
     * Aggregate (computed on every update, never persisted):
     *   knownCount      — number of distinct fields we have observed
     *   invalidCount    — number of fields whose latest state is 'invalid'
     *   validCount      — number of fields whose latest state is 'valid'
     *   aggregateState  — 'invalid' if any invalid, else 'valid' when at
     *                     least one field is known, else 'pending'
     *
     * The applier is the existing `applyOnePatch` — we synthesize patch
     * objects targeting the form's instance id, then feed them in with a
     * pseudo-captured envelope (same trick as the SSE bridge). Nothing
     * new lands on the DOM mutation engine; the form layer cannot do
     * anything the field layer couldn't already do.
     *
     * State is keyed by form instance id and is purely in-memory; a
     * page reload starts fresh. There is intentionally no broadcast,
     * no transport, and no persistence — the aggregate is a derived
     * view of dispatch responses the page has already seen.
     */
    var FORM_AGGREGATE_ATTR = 'data-ui-form-aggregate';
    var FIELD_NAME_ATTR = 'data-ui-field-name';
    /** form instance id → { fields: { fieldKey → state }, lastAt: number } */
    var FORM_AGGREGATE_STATE = {};

    function updateFormAggregate(response, captured) {
        if (!response || typeof response !== 'object') return;
        var debug = response.debug;
        if (!debug || typeof debug !== 'object') return;
        var validation = debug.validation;
        if (!validation || typeof validation !== 'object') return;
        var state = validation.state;
        if (state !== 'valid' && state !== 'invalid') return;

        var fieldInstance = (captured && captured.instanceId) ? captured.instanceId : null;
        if (typeof fieldInstance !== 'string' || !IDENTIFIER_RE.test(fieldInstance)) return;

        var fieldRoot = document.querySelector(
            '[data-ui-component-instance-id="' + cssAttrEscape(fieldInstance) + '"]'
        );
        if (!fieldRoot || !fieldRoot.closest) return;

        var formRoot = fieldRoot.parentNode && fieldRoot.parentNode.closest
            ? fieldRoot.parentNode.closest('[' + FORM_AGGREGATE_ATTR + '="1"][data-ui-component-instance-id]')
            : null;
        if (!formRoot) return;

        var formInstance = formRoot.getAttribute('data-ui-component-instance-id');
        if (typeof formInstance !== 'string' || !IDENTIFIER_RE.test(formInstance)) return;

        var fieldName = fieldRoot.getAttribute(FIELD_NAME_ATTR);
        if (typeof fieldName === 'string' && !IDENTIFIER_RE.test(fieldName)) {
            fieldName = null;
        }
        // Fall back to instance id as the field key so anonymous fields
        // still aggregate distinctly. The key is internal to the
        // runtime; it is never exposed in patches.
        var fieldKey = (fieldName && fieldName !== '') ? fieldName : fieldInstance;

        var bucket = FORM_AGGREGATE_STATE[formInstance];
        if (!bucket) {
            bucket = { fields: {}, lastAt: 0 };
            FORM_AGGREGATE_STATE[formInstance] = bucket;
        }

        var message = null;
        if (typeof validation.message === 'string') {
            message = validation.message;
        }
        bucket.fields[fieldKey] = { state: state, message: message };
        bucket.lastAt = (typeof Date !== 'undefined' && Date.now) ? Date.now() : 0;

        var summary = computeFormAggregate(bucket, formInstance);
        applyAggregatePatches(formInstance, summary);

        try {
            document.dispatchEvent(new CustomEvent('semitexa:ui-form:aggregate', {
                detail: {
                    formInstance: formInstance,
                    fieldKey: fieldKey,
                    fieldState: bucket.fields[fieldKey],
                    summary: summary
                },
                bubbles: false,
                cancelable: false
            }));
        } catch (err) {
            // CustomEvent constructor failure (very old browsers) is a
            // non-fatal observability issue — the DOM patches above
            // already ran.
        }
    }

    function computeFormAggregate(bucket, formInstance) {
        var invalidCount = 0;
        var validCount = 0;
        var knownCount = 0;
        var keys = Object.keys(bucket.fields);
        for (var i = 0; i < keys.length; i++) {
            knownCount++;
            var s = bucket.fields[keys[i]];
            if (s && s.state === 'invalid') {
                invalidCount++;
            } else if (s && s.state === 'valid') {
                validCount++;
            }
        }
        var aggregateState;
        if (invalidCount > 0) {
            aggregateState = 'invalid';
        } else if (knownCount > 0) {
            aggregateState = 'valid';
        } else {
            aggregateState = 'pending';
        }
        return {
            knownCount: knownCount,
            invalidCount: invalidCount,
            validCount: validCount,
            aggregateState: aggregateState,
            message: composeAggregateMessage(wordsOf(instanceRoot(formInstance), 'data-ui-form-words'), invalidCount, knownCount)
        };
    }

    /** `word` says it in the language of the page (form.html.twig). */
    function composeAggregateMessage(word, invalidCount, knownCount) {
        if (knownCount === 0) return word('pending', 'No fields validated yet.');
        if (invalidCount === 1) return word('one_invalid', '1 field needs attention.');
        if (invalidCount > 1) return word('many_invalid', '{count} fields need attention.', { count: invalidCount });
        if (knownCount === 1) return word('one_valid', '1 field validated — looks good.');
        return word('all_valid', 'All {count} validated fields look good.', { count: knownCount });
    }

    function applyAggregatePatches(formInstance, summary) {
        var patches = [
            {
                op: 'setText',
                target: { instance: formInstance, name: 'form-status' },
                value: summary.message
            },
            {
                op: 'setAttribute',
                target: { instance: formInstance },
                attribute: 'ui-state',
                value: summary.aggregateState
            }
        ];
        var pseudoCaptured = { instanceId: formInstance, source: 'form-aggregate' };
        for (var i = 0; i < patches.length; i++) {
            applyOnePatch(patches[i], pseudoCaptured, i);
        }
    }

    function formAggregateSnapshot(formInstance) {
        if (typeof formInstance === 'string') {
            var bucket = FORM_AGGREGATE_STATE[formInstance];
            if (!bucket) {
                return null;
            }
            return {
                formInstance: formInstance,
                fields: shallowCloneFields(bucket.fields),
                summary: computeFormAggregate(bucket, formInstance)
            };
        }
        var out = {};
        var keys = Object.keys(FORM_AGGREGATE_STATE);
        for (var i = 0; i < keys.length; i++) {
            var fInstance = keys[i];
            out[fInstance] = {
                formInstance: fInstance,
                fields: shallowCloneFields(FORM_AGGREGATE_STATE[fInstance].fields),
                summary: computeFormAggregate(FORM_AGGREGATE_STATE[fInstance], fInstance)
            };
        }
        return out;
    }

    function formAggregateReset(formInstance) {
        if (typeof formInstance === 'string') {
            delete FORM_AGGREGATE_STATE[formInstance];
            return;
        }
        FORM_AGGREGATE_STATE = {};
    }

    function shallowCloneFields(fields) {
        var out = {};
        var keys = Object.keys(fields);
        for (var i = 0; i < keys.length; i++) {
            out[keys[i]] = { state: fields[keys[i]].state, message: fields[keys[i]].message };
        }
        return out;
    }

    /**
     * Opt-in Server-Sent Events bridge.
     *
     * Until `sse.attach({url})` is called, the runtime opens NO
     * EventSource. The bridge subscribes to a server-side channel that
     * was authorised via a signed token (the URL must already include
     * the token; the bridge treats it as opaque).
     *
     * Message contract:
     *   - The server emits events named `ui.patch`. The frame body is
     *     a JSON object `{v, patches, messageId?, publishedAt?}`. The
     *     bridge refuses unknown schema versions.
     *   - The bridge feeds the `patches` array into the SAME
     *     applyResponsePatches path used by POST /__semitexa_hug
     *     responses. There is no second DOM mutation engine.
     *   - The bridge also listens for `connected` and `close` events
     *     so consumers can correlate UI state with stream lifecycle.
     *
     * Lifecycle CustomEvents on `document`:
     *   semitexa:ui-sse:connected     (after `connected` event;
     *                                  detail = {detail, url})
     *   semitexa:ui-sse:message       (every `ui.patch` event;
     *                                  detail = {message, url})
     *   semitexa:ui-sse:patch-applied (one per applied patch in the
     *                                  message; detail = {patch, index})
     *   semitexa:ui-sse:patch-failed  (one per failed patch;
     *                                  detail = {patch, index, reason})
     *   semitexa:ui-sse:close         (on server `close` event;
     *                                  detail = {detail, url})
     *   semitexa:ui-sse:expired       (a live page's stream was refused for
     *                                  good; detail = {url})
     *   semitexa:ui-sse:error         (transport error;
     *                                  detail = {phase, error?, url})
     */
    var ATTACHED_SSE_CONNECTIONS = [];
    var SSE_MESSAGE_VERSION = 1;
    // url -> last `connected` timestamp (ms). A second `connected` for the
    // same url means the stream re-established after a drop (native
    // EventSource reconnect, or an explicit visibility revive) — used to
    // emit `semitexa:ui-sse:reconnected` so page consumers (e.g. the grid)
    // can re-sync state that may have been published while the socket was
    // down. Keyed by url so two distinct streams do not cross-trigger.
    var SSE_LAST_CONNECTED_AT = {};
    // By url, so a stream reopened at its age cap remembers the page was live.
    var SSE_WAS_LIVE = {};
    var KISS_PATH = '/__semitexa_kiss';
    // The last frame id each stream got (`k<connection>.<n>`, numbered by the
    // server's replay transport), by url. A NEW EventSource for the same url (a
    // revived tab, a reopened stream) carries it as `last_event_id`, so the
    // server replays what the dying connection never delivered; the browser's
    // own reconnect sends it as the Last-Event-ID header by itself.
    var SSE_LAST_REPLAY_ID = {};
    var SSE_REPLAY_ID_RE = /^k[0-9a-f]{6}\.\d+$/;
    // A live KISS stream that is refused (a 429 at the server's per-address
    // cap, most often: visitors behind one NAT share it; a 502 of the proxy
    // while the application restarts) is opened again later instead of given
    // up: its feeds pull meanwhile and go live again once it connects.
    // { attempts, timer, from: the first of the waits below }. One that never
    // connected waits for the server's Retry-After (30 s) first, one that had
    // been open starts sooner: a restart is over in seconds. Each wait has
    // jitter so the tabs of one address do not come back together. An
    // EventSource cannot read the status, so a 401 is retried too; after the
    // last wait the feeds stop for good and the page is told.
    // By SESSION, not url: the page's first stream may carry a deferred
    // request id (expired after 120 s, then refused whatever the cap), and a
    // feed subscribed during the wait opens the plain live url; any live
    // stream of the session that connects ends the wait. The retry opens the
    // plain live url, which the server admits exactly as the first one: a
    // live request never takes the deferred door (SseRequestGuard).
    var KISS_RETRY = {};
    var KISS_RETRY_WAITS_MS = [5000, 15000, 30000, 60000, 120000, 240000, 300000, 300000];
    var KISS_RETRY_NEVER_OPEN = 2; // the first wait of a stream that never connected
    // A refused drain is asked for again too: what it was to bring waits on
    // the server. The first wait is short, since the form that asked is still
    // held (REST_OF_ANSWER_MS).
    var DRAIN_RETRY = null; // { attempts, timer } while an answer waits
    var DRAIN_RETRY_WAITS_MS = [500, 2000, 8000, 30000];
    var SSE_CLOSED = 2; // EventSource.CLOSED: the browser gave the stream up

    function withReplayId(url) {
        var last = SSE_LAST_REPLAY_ID[url];
        if (typeof last !== 'string' || last === '') {
            return url;
        }
        return url + (url.indexOf('?') === -1 ? '?' : '&') + 'last_event_id=' + encodeURIComponent(last);
    }

    // A frame is announced, and a runtime that has not loaded yet misses it: with
    // semitexa-twig.js late, a slot waited for its fallback and a component had
    // none. So the frames stay here until that runtime takes them: the last one
    // per slot, per component and the end of the phase, which is as many as the
    // page has parts, so a live page cannot push a component's frame out.
    var frameBacklog = {};

    function backlogKey(message) {
        if (message.type === 'deferred_block') return 'slot:' + message.slot_id;
        if (message.type === 'deferred_component') return 'component:' + message.instance_id;
        return message.type === 'done' ? 'done' : null;
    }

    function emitFrame(detail) {
        var key = frameBacklog === null ? null : backlogKey(detail.message);
        // In place: a slot refreshed after `done` still replays before it.
        if (key !== null) frameBacklog[key] = detail;
        emitTransportEvent('semitexa:ui-sse:frame', detail);
    }

    /** What reached this page's session before its runtime loaded, oldest first. */
    function takeEarlyFrames(sessionId) {
        var kept = frameBacklog || {};
        var addressed = 'session_id=' + encodeURIComponent(sessionId) + '&';
        frameBacklog = null;
        return Object.keys(kept).map(function (key) { return kept[key]; }).filter(function (detail) {
            return String(detail.url).indexOf(addressed) !== -1;
        });
    }

    function attachSse(options) {
        if (typeof options !== 'object' || options === null) {
            options = {};
        }
        var url = typeof options.url === 'string' ? options.url : '';
        if (url === '') {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] sse.attach: missing options.url.');
            }
            return function () {};
        }
        if (typeof EventSource !== 'function') {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] sse.attach: EventSource is not available.');
            }
            emitTransportEvent('semitexa:ui-sse:error', {
                phase: 'unsupported',
                url: url
            });
            return function () {};
        }

        // Same-URL dedupe — opening a second EventSource to the same
        // URL would duplicate every typed-message handler. Phase 3
        // Part 3 allows callers to attach idempotently (the page-level
        // helper may run twice during HMR / partial re-renders).
        for (var existing = 0; existing < ATTACHED_SSE_CONNECTIONS.length; existing++) {
            if (ATTACHED_SSE_CONNECTIONS[existing].url === url) {
                return detacherOf(ATTACHED_SSE_CONNECTIONS[existing]);
            }
        }

        var source;
        try {
            source = new EventSource(withReplayId(url), { withCredentials: false });
            source.__semitexaUrl = url;
        } catch (err) {
            emitTransportEvent('semitexa:ui-sse:error', {
                phase: 'construct',
                error: err,
                url: url
            });
            return function () {};
        }

        source.addEventListener('connected', function (ev) {
            var parsed = parseSseFrame(ev);
            emitTransportEvent('semitexa:ui-sse:connected', {
                detail: parsed,
                url: url
            });
            // Reconnect detection: the FIRST `connected` for this url is the
            // initial open; every later one is a new connection, and the server
            // dropped the old one's feed subscriptions with it. Signal consumers
            // to re-subscribe. (This used to require two seconds since the
            // previous `connected`, so a stream that dropped and came back
            // quickly kept its feeds unsubscribed.)
            var nowTs = (typeof Date !== 'undefined' && Date.now) ? Date.now() : 1;
            var prevTs = SSE_LAST_CONNECTED_AT[url] || 0;
            SSE_LAST_CONNECTED_AT[url] = nowTs || 1;
            if (prevTs !== 0) {
                emitTransportEvent('semitexa:ui-sse:reconnected', {
                    url: url,
                    sincePreviousMs: nowTs - prevTs
                });
            }
            // A live stream of a session that was refused: the wait ends and
            // the feeds paused on it go live.
            var connectedSession = kissSessionOf(url);
            if (connectedSession !== null && KISS_RETRY[connectedSession] && url.indexOf('mode=' + SSE_TRANSPORT_MODE_LIVE) !== -1) {
                endKissWait(connectedSession);
                rehomeSubscriptions();
            }
        });

        // The server no longer holds the frame this reconnect named: what was
        // missed is lost, and consumers re-sync from fresh snapshots (feeds do
        // on the `reconnected` signal that follows).
        source.addEventListener('ui.stream.reset', function (ev) {
            emitTransportEvent('semitexa:ui-sse:reset', {
                detail: parseSseFrame(ev),
                url: url
            });
        });

        source.addEventListener('ui.patch', function (ev) {
            var parsed = parseSseFrame(ev);
            if (parsed === null) {
                emitTransportEvent('semitexa:ui-sse:error', {
                    phase: 'parse',
                    url: url
                });
                return;
            }
            // Shape-detect: canonical typed message from the kiss stream
            // carries `_type: 'ui.patch'` + a single `patch` body and
            // wraps it in a `componentInstanceId` envelope. A legacy
            // patch-array shape `{v, patches[]}` is still tolerated for
            // safety; we route by shape, not by URL.
            if (parsed._type === 'ui.patch') {
                emitTransportEvent('semitexa:ui-sse:message', {
                    message: parsed,
                    url: url
                });
                applyCanonicalUiPatch(parsed);
                return;
            }
            if (parsed.v !== SSE_MESSAGE_VERSION) {
                emitTransportEvent('semitexa:ui-sse:error', {
                    phase: 'version',
                    received: parsed.v,
                    expected: SSE_MESSAGE_VERSION,
                    url: url
                });
                return;
            }
            emitTransportEvent('semitexa:ui-sse:message', {
                message: parsed,
                url: url
            });
            applySsePatches(parsed.patches);
        });

        // Canonical typed `ui.componentState` — whole-state snapshot
        // for one component instance. No DOM consumer ships in this
        // slice (grid migration is Phase 4); we surface a safe
        // CustomEvent so future consumers can subscribe without
        // re-parsing the SSE frame.
        source.addEventListener('ui.componentState', function (ev) {
            var parsed = parseSseFrame(ev);
            if (parsed === null || parsed._type !== 'ui.componentState') {
                emitTransportEvent('semitexa:ui-sse:error', {
                    phase: 'parse',
                    url: url
                });
                return;
            }
            emitTransportEvent('semitexa:ui-sse:component-state', {
                message: parsed,
                url: url
            });
        });

        // Canonical typed `ui.error` — operator-safe error surface
        // delivered over the canonical SSE channel. The frame body
        // already contains only `reason` + `message` + optional
        // `correlationId` (the framework's UiErrorMessage value object
        // enforces the no-FQCN / no-trace contract at construction
        // time). We surface a CustomEvent without touching the DOM.
        source.addEventListener('ui.error', function (ev) {
            var parsed = parseSseFrame(ev);
            if (parsed === null || parsed._type !== 'ui.error') {
                emitTransportEvent('semitexa:ui-sse:error', {
                    phase: 'parse',
                    url: url
                });
                return;
            }
            emitTransportEvent('semitexa:ui-sse:error-message', {
                message: parsed,
                url: url
            });
            refusedSubscription(parsed);
        });

        source.addEventListener('close', function (ev) {
            var parsed = parseSseFrame(ev);
            // Deterministic teardown. SSR's AsyncResourceSseServer
            // emits `event: close` once it has flushed the drain
            // queue; if we do not call `source.close()` here, the
            // browser's EventSource would treat the server-initiated
            // shutdown as a transient error and silently reconnect,
            // which defeats the whole point of drain mode. Idempotent
            // on `live` streams that never receive a server-side
            // close.
            closeForGood(parsed);
            // A live stream the server closed only because it reached its age
            // cap (SSE_MAX_CONNECTION_AGE_SECONDS) is not a teardown: open it
            // again at once. The fresh `connected` frame is a reconnect, so
            // every feed re-subscribes. Without this a live page went deaf ten
            // minutes after it opened, and showed new rows only on reload.
            if (parsed && parsed.reason === 'max_age' && url.indexOf('mode=' + SSE_TRANSPORT_MODE_DRAIN) === -1) {
                attachSse({ url: url });
            }
        });

        // SSE transport unification · Phase 3 — multiplex demux. The shared KISS
        // connection now also carries feed frames (collection/document) for the
        // page's subscriptions, each tagged with its `streaming_id`. Route each to
        // the registered subscription callback; an unrecognised id falls through to
        // the generic `semitexa:ui-sse:frame` re-emit, so nothing regresses.
        SSE_DATA_FRAME_TYPE_LIST.forEach(function (type) {
            source.addEventListener(type, function (ev) {
                var parsed = parseSseFrame(ev);
                if (parsed === null) {
                    return;
                }
                if (!routeSubscriptionFrame(parsed)) {
                    emitFrame({ message: parsed, url: url });
                }
            });
        });

        // Forward default (unnamed) SSE frames so a consumer can subscribe to
        // the SINGLE shared stream instead of opening its own EventSource. The
        // deferred-SSR runtime (semitexa-twig.js) carries its deferred_block /
        // deferred_component / done frames in the JSON body with no `event:`
        // line, so they land here on `message` rather than on the typed
        // listeners above (ui.patch / ui.componentState / ui.error / connected
        // / close), which are dispatched by name and never reach this handler.
        source.onmessage = function (ev) {
            var parsed = parseSseFrame(ev);
            if (parsed === null) {
                return;
            }
            emitFrame({
                message: parsed,
                url: url
            });
            if (parsed.live === true) {
                SSE_WAS_LIVE[url] = true;
            }
            // The server says a retry cannot help: the request expired or is not
            // this page's. Left alone, the browser reconnected and was refused
            // for as long as the tab stayed open. A drain stream says the same when
            // it finishes, and not always with a `close` event after it: a page with
            // a slot was reopened every 3 s and delivered the slot again each time.
            if (parsed.reconnect === false && url.indexOf('mode=' + SSE_TRANSPORT_MODE_DRAIN) !== -1) {
                closeForGood(parsed);
            } else if (parsed.reconnect === false) {
                closeForGood(parsed);
                // Nothing reaches a feed on this stream any more; pull still can.
                if (url.indexOf(KISS_PATH) !== -1) {
                    endKissWait(kissSessionOf(url));
                    failAllSubscriptions();
                }
                if (SSE_WAS_LIVE[url]) {
                    announceStreamExpired(url);
                }
            }
        };

        source.onerror = function (err) {
            emitTransportEvent('semitexa:ui-sse:error', {
                phase: 'transport',
                error: err,
                url: url
            });
            // A KISS stream that drops after connecting stays on the browser's
            // own reconnect, and the `reconnected` signal re-subscribes. The
            // browser gives up at the first answer that is no stream (a 429, a
            // 502), and one that never connected it would ask for every few
            // seconds: both are closed here and opened again after a wait.
            if (url.indexOf(KISS_PATH) !== -1 && (!SSE_LAST_CONNECTED_AT[url] || source.readyState === SSE_CLOSED)) {
                try { source.close(); } catch (closeErr) { /* ignore */ }
                var failedIdx = ATTACHED_SSE_CONNECTIONS.indexOf(entry);
                if (failedIdx >= 0) {
                    ATTACHED_SSE_CONNECTIONS.splice(failedIdx, 1);
                }
                if (kissSessionOf(url) === null) {
                    failAllSubscriptions();
                } else if (url.indexOf('mode=' + SSE_TRANSPORT_MODE_LIVE) !== -1) {
                    refusedKissStream(kissSessionOf(url), url);
                } else {
                    // The feeds ride the live stream: a drain takes none with it.
                    refusedDrain(url);
                }
            }
        };

        function closeForGood(detail) {
            try { source.close(); } catch (closeErr) { /* ignore */ }
            var idx = ATTACHED_SSE_CONNECTIONS.indexOf(entry);
            if (idx >= 0) {
                ATTACHED_SSE_CONNECTIONS.splice(idx, 1);
            }
            // Announce only once the connection is gone: a listener that
            // reopens the same URL (drain mode, answers that arrived while
            // this drain was open) would otherwise be de-duplicated against
            // the dying connection — and every later answer would wait.
            emitTransportEvent('semitexa:ui-sse:close', {
                detail: detail,
                url: url
            });
        }

        var entry = { url: url, source: source };
        ATTACHED_SSE_CONNECTIONS.push(entry);
        return detacherOf(entry);
    }

    /**
     * What whoever attached a stream takes it off the page with. The wait of a
     * live one that was refused ends too, unless the page itself needs it.
     */
    function detacherOf(entry) {
        return function detach() {
            try { entry.source.close(); } catch (e) { /* ignore */ }
            var idx = ATTACHED_SSE_CONNECTIONS.indexOf(entry);
            if (idx >= 0) {
                ATTACHED_SSE_CONNECTIONS.splice(idx, 1);
            }
            var sessionId = kissSessionOf(entry.url);
            if (entry.url.indexOf('mode=' + SSE_TRANSPORT_MODE_LIVE) !== -1 && !pageNeedsLive(sessionId)) {
                endKissWait(sessionId);
            }
        };
    }

    /** A page that was live has stopped updating for good, and only a reload brings it back. */
    function announceStreamExpired(url) {
        var message = pageWord('stopped', 'This page stopped updating. Reload it to see the latest.');
        emitTransportEvent('semitexa:ui-sse:expired', { url: url });
        var toast = window.SemitexaUi && window.SemitexaUi.toast;
        if (typeof toast === 'function') {
            toast(message, { status: TOAST_STATUS.warning });
        } else {
            emitTransportEvent('semitexa:ui-toast', { message: message, level: TOAST_STATUS.warning });
        }
    }

    function parseSseFrame(ev) {
        if (!ev || typeof ev.data !== 'string' || ev.data === '') {
            return null;
        }
        var origin = ev.target && ev.target.__semitexaUrl;
        if (typeof origin === 'string' && typeof ev.lastEventId === 'string' && SSE_REPLAY_ID_RE.test(ev.lastEventId)) {
            SSE_LAST_REPLAY_ID[origin] = ev.lastEventId;
        }
        try {
            return JSON.parse(ev.data);
        } catch (err) {
            return null;
        }
    }

    /**
     * Apply one canonical typed `ui.patch` envelope from
     * `/__semitexa_kiss`. The envelope wraps a SINGLE patch body
     * alongside its `componentInstanceId` (the framework's
     * UiPatchMessage value object). We route the inner patch object
     * through the same safe applier the legacy SSE stream uses, with
     * a pseudo-captured carrying `instanceId` so the
     * `target_instance_mismatch` defense-in-depth check still fires.
     */
    function applyCanonicalUiPatch(parsed) {
        if (!parsed || typeof parsed !== 'object') {
            return;
        }
        var componentInstanceId = typeof parsed.componentInstanceId === 'string'
            ? parsed.componentInstanceId
            : null;
        var patch = parsed.patch && typeof parsed.patch === 'object' ? parsed.patch : null;
        if (patch === null) {
            return;
        }
        var question = questionOf(parsed.correlationId);
        if (question.whole || overtakenByReset(question)) return;
        var pseudoCaptured = componentInstanceId !== null
            ? { instanceId: componentInstanceId, source: 'sse-canonical' }
            : { source: 'sse-canonical' };
        pseudoCaptured.asked = question;
        applyOnePatchForSse(patch, pseudoCaptured, 0);
        if (question.done) freeForm(question.hold);
    }

    /**
     * Feed SSE-delivered patches into the SAME safe applier the dispatch
     * transport uses. We synthesize a minimal `captured`-like envelope
     * carrying instanceId so applyOnePatch's defense-in-depth
     * instance-mismatch check still has something to compare against.
     * The patch's own `target.instance` remains authoritative.
     */
    function applySsePatches(patches) {
        if (!isArray(patches) || patches.length === 0) {
            return;
        }
        for (var i = 0; i < patches.length; i++) {
            var patch = patches[i];
            var instanceId = (patch && patch.target && typeof patch.target.instance === 'string')
                ? patch.target.instance
                : null;
            var ssePseudoCaptured = instanceId !== null
                ? { instanceId: instanceId, source: 'sse' }
                : { source: 'sse' };
            applyOnePatchForSse(patch, ssePseudoCaptured, i);
        }
    }

    function applyOnePatchForSse(patch, pseudoCaptured, index) {
        // Wrap the dispatch-path patch applier with SSE-specific
        // lifecycle event names — same validation rules, same DOM
        // operations. We listen on the dispatch events once and
        // re-emit under the sse namespace for any patch we applied in
        // this batch; that's noisier than necessary, so we instead
        // call applyOnePatch directly and rely on its lifecycle
        // emission, then ALSO emit the SSE-specific event.
        var prevAppliedHandler = null;
        var prevFailedHandler = null;
        var matchedApplied = false;
        var matchedFailed = false;
        function onApplied(ev) {
            if (matchedApplied) return;
            var d = ev.detail || {};
            if (d.index === index && d.patch === patch) {
                matchedApplied = true;
                emitTransportEvent('semitexa:ui-sse:patch-applied', {
                    patch: patch,
                    index: index
                });
            }
        }
        function onFailed(ev) {
            if (matchedFailed) return;
            var d = ev.detail || {};
            if (d.index === index && d.patch === patch) {
                matchedFailed = true;
                emitTransportEvent('semitexa:ui-sse:patch-failed', {
                    patch: patch,
                    index: index,
                    reason: d.reason
                });
            }
        }
        document.addEventListener('semitexa:ui-patch:applied', onApplied);
        document.addEventListener('semitexa:ui-patch:failed', onFailed);
        try {
            applyOnePatch(patch, pseudoCaptured, index);
        } finally {
            document.removeEventListener('semitexa:ui-patch:applied', onApplied);
            document.removeEventListener('semitexa:ui-patch:failed', onFailed);
        }
    }

    /**
     * Programmatic dispatch API for non-native gestures.
     *
     * The standard capture path (handleNativeEvent) only fires for DOM
     * events whose name matches a manifest entry (e.g. `submit`,
     * `change`, `click`). Component runtimes that synthesise their own
     * gesture vocabulary — grid sort, paginate, etc. — can publish
     * captures programmatically via this API. The synthesised capture
     * runs through the same notifyListeners pipeline as a native event,
     * so the auto-attached transport, custom-event observers, and form-
     * aggregate logic all behave identically.
     *
     * Caller responsibilities:
     *   - The instance MUST have a parsed manifest. Pages that omit the
     *     manifest script tag get a `false` return.
     *   - The (part, event) pair MUST match a manifest entry. Unknown
     *     pairs return `false` without firing anything.
     *   - `value` is forwarded verbatim into the captured object's
     *     `value` field. The transport wraps it as `payload.value`. Pass
     *     a structured object (`{col, dir}` for sort, `{cursor}` for
     *     paginate) when the gesture carries multi-key intent.
     *
     * Returns `true` when a captured object was published, `false`
     * otherwise. The boolean lets callers fall back to a legacy
     * transport (e.g. `fetch(/grid-data)`) when the new path is not
     * available for the current instance.
     */
    function dispatchProgrammatic(opts) {
        if (typeof opts !== 'object' || opts === null) {
            return false;
        }
        var instanceId = typeof opts.instanceId === 'string' ? opts.instanceId : '';
        var partName   = typeof opts.part === 'string' ? opts.part : '';
        var eventName  = typeof opts.event === 'string' ? opts.event : '';
        if (instanceId === '' || partName === '' || eventName === '') {
            return false;
        }
        var manifest = findManifestForInstance(instanceId);
        if (!manifest) {
            return false;
        }
        var entry = null;
        for (var i = 0; i < manifest.events.length; i++) {
            if (manifest.events[i].p === partName && manifest.events[i].e === eventName) {
                entry = manifest.events[i];
                break;
            }
        }
        if (entry === null) {
            return false;
        }
        var captured = {
            component: manifest.c,
            instanceId: manifest.i,
            part: entry.p,
            event: entry.e,
            updates: entry.u || null,
            ctx: entry.ctx,
            value: 'value' in opts ? opts.value : null,
            originalEvent: null,
            manifestVersion: manifest.v
        };
        if (typeof console !== 'undefined' && console.debug) {
            console.debug(
                '[semitexa-ui] dispatch (programmatic)',
                captured.component + '#' + captured.instanceId,
                captured.part + '.' + captured.event,
                captured
            );
        }
        try {
            document.dispatchEvent(new CustomEvent('semitexa:ui-event:captured', {
                detail: captured,
                bubbles: false,
                cancelable: false
            }));
        } catch (err) {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] CustomEvent dispatch failed', err);
            }
        }
        notifyListeners(captured);
        return true;
    }

    window.SemitexaUi = Object.assign(window.SemitexaUi || {}, {
        version: '1.0',
        scan: scan,
        manifests: manifests,
        onCapture: onCapture,
        dispatch: dispatchProgrammatic,
        transport: {
            attach: attachTransport
        },
        sse: {
            attach: attachSse,
            subscribe: sseSubscribe,
            takeEarlyFrames: takeEarlyFrames,
            sessionId: readPageSseSessionId
        },
        forms: {
            snapshot: formAggregateSnapshot,
            reset: formAggregateReset,
            values: formValues
        },
        // Morph an element into freshly rendered HTML in place (focus, caret,
        // an open dialog survive): the island runtime's re-render.
        morph: function (from, to) {
            updatePage(null, false, function () {
                morphElement(from, to);
                scan(document);
            });
        }
    });

    /**
     * Gated auto-attach for the canonical inbound transport.
     *
     * Trigger condition: at least one signed platform-ui component
     * manifest is present on the page AND no caller has already wired
     * a transport AND `fetch` is available AND the page has not opted
     * out via `window.SEMITEXA_UI_DISABLE_AUTOATTACH`.
     *
     * Why this is safe:
     *   - A signed manifest is an unambiguous server-issued opt-in.
     *     Non-platform-ui pages emit no manifest → no auto-attach →
     *     zero network impact.
     *   - The capture listener fires only for DOM events declared
     *     inside a parsed manifest. Other forms on the same page
     *     (e.g. a static `<form action="/checkout">`) are NOT
     *     captured — `handleNativeEvent` walks up to a
     *     `[data-ui-component-instance-id]` ancestor and bails out
     *     when there is none.
     *   - The auto-attached transport posts to HUG
     *     (`/__semitexa_hug`). A page that attaches its own transport
     *     first still wins (page-level script tags execute
     *     synchronously; the auto-attach runs after `scan()` +
     *     observer setup).
     *
     * Opt-out for tests / niche pages:
     *
     *     window.SEMITEXA_UI_DISABLE_AUTOATTACH = true;
     *
     * Must be set before the runtime script loads (it lives in the
     * IIFE's closure once evaluated).
     */
    function maybeAutoAttachTransport() {
        if (window.SEMITEXA_UI_DISABLE_AUTOATTACH === true) {
            return;
        }
        if (parsedManifests.length === 0) {
            return;
        }
        if (attachedTransports.length > 0) {
            return;
        }
        if (typeof fetch !== 'function') {
            return;
        }
        attachTransport({ endpoint: DEFAULT_TRANSPORT_ENDPOINT });
    }

    /**
     * Gated auto-open for the canonical SSE patch stream.
     *
     * Trigger condition: the page advertised a subscriber channel id
     * via `<meta name="semitexa-ui-sse-session" content="<id>">`, the
     * page has not opted out via `window.SEMITEXA_UI_DISABLE_AUTOATTACH`,
     * EventSource is available, and the id matches the safe
     * `[A-Za-z0-9][A-Za-z0-9_-]{0,127}` shape (same alphabet the
     * server-side dispatcher accepts on the signed `sub` claim).
     *
     * NOTE: there is intentionally NO `parsedManifests.length > 0`
     * gate. Pages that opt into the canonical stream may render
     * components without `#[UiOn]` handlers (e.g. a read-only
     * component that still wants to receive `ui.componentState`
     * frames). The meta tag is the explicit
     * opt-in; the manifest count is irrelevant for the SSE open
     * decision.
     *
     * Pages that never render the meta tag (the default for
     * components added before this slice) get no SSE auto-open and
     * the dispatcher keeps delivering patches inline — fully
     * backward-compatible.
     *
     * Why this is safe to run unconditionally on every platform-ui
     * page:
     *
     *   - The meta tag is an unambiguous server-issued opt-in. The
     *     id it carries is the same value the page's signed ctxs
     *     hold under `sub`, so the dispatcher can only publish into
     *     a channel that this very page minted.
     *   - `attachSse({url})` already deduplicates same-URL attaches,
     *     so even if a caller manually attached the same KISS URL
     *     first, no second EventSource opens.
     *   - The framework's existing `semitexa-twig.js` deferred SSR
     *     stream opens a DIFFERENT URL
     *     (`/__semitexa_kiss?session_id=<X>&deferred_request_id=<Y>`),
     *     so two distinct streams coexist without competing for the
     *     same channel.
     */
    var SSE_SESSION_ID_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
    var SSE_SESSION_META_NAME = 'semitexa-ui-sse-session';
    var SSE_TRANSPORT_MODE_META_NAME = 'semitexa-ui-transport-mode';
    var SSE_LOCALE_META_NAME = 'semitexa-ui-locale';
    var SSE_TRANSPORT_MODE_DRAIN = 'drain';
    var SSE_TRANSPORT_MODE_LIVE = 'live';

    function readPageSseSessionId() {
        if (!document.querySelector) {
            return null;
        }
        var meta = document.querySelector(
            'meta[name="' + SSE_SESSION_META_NAME + '"]'
        );
        if (!meta || !meta.getAttribute) {
            return null;
        }
        var raw = meta.getAttribute('content');
        if (typeof raw !== 'string' || raw === '') {
            return null;
        }
        if (!SSE_SESSION_ID_SAFE_RE.test(raw)) {
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] sse session id has unsafe shape; ignored');
            }
            return null;
        }
        return raw;
    }

    // ---- SSE transport unification · Phase 3: subscription multiplexer --------
    //
    // One KISS connection carries MANY feed subscriptions. `subscribe()` POSTs a
    // subscribe control to the feed route; the server attaches the feed to this
    // page's KISS session and pushes the feed's frames — each tagged with the
    // subscription's `streaming_id` — over the shared connection, which the
    // demux listeners in attachSse route back to the right callback. A consumer
    // (grid / collab form) thus rides the ONE connection instead of opening its
    // own EventSource. Degrades to a no-op when the page has no KISS session (the
    // caller then keeps its own-EventSource fallback).

    var SSE_SUBSCRIPTIONS = {}; // subscription_id -> { id, feed, params, onFrame, session, … }
    var SSE_DATA_FRAME_TYPE_LIST = [
        'ui.document.data', 'ui.document.error',
        'ui.collection.data', 'ui.collection.error', 'ui.collection.patch'
    ];

    /** True when a LIVE-mode KISS connection is already attached (URL carries mode=live). */
    function hasLiveSseConnection(sessionId) {
        var addressed = 'session_id=' + encodeURIComponent(sessionId) + '&';
        for (var i = 0; i < ATTACHED_SSE_CONNECTIONS.length; i++) {
            var u = ATTACHED_SSE_CONNECTIONS[i].url || '';
            if (u.indexOf('mode=' + SSE_TRANSPORT_MODE_LIVE) !== -1 && u.indexOf(addressed) !== -1) {
                return true;
            }
        }
        return false;
    }

    /** A drain-mode connection for this session is attached: the page's first one (with its deferred request id) included. */
    function hasDrainSseConnection(sessionId) {
        var addressed = 'session_id=' + encodeURIComponent(sessionId) + '&';
        for (var i = 0; i < ATTACHED_SSE_CONNECTIONS.length; i++) {
            var u = ATTACHED_SSE_CONNECTIONS[i].url || '';
            if (u.indexOf('mode=' + SSE_TRANSPORT_MODE_DRAIN) !== -1 && u.indexOf(addressed) !== -1) {
                return true;
            }
        }
        return false;
    }

    /** Ensure a LIVE shared KISS connection is open (collab/grids need it live). */
    function ensureKissOpen(sessionId) {
        if (typeof EventSource !== 'function') {
            return false;
        }
        // A subscription needs a LIVE connection. Checking only the count was a
        // bug: a drain-mode connection (opened to flush deferred placeholders)
        // closes after the flush, so a subscription riding it would lose its feed.
        // Open the live URL whenever this session has no LIVE connection — a live page
        // already opened it (attachSse de-dupes the identical URL → no-op); a
        // drain-only page gets its live connection forced here by the subscriber.
        if (!hasLiveSseConnection(sessionId)) {
            attachSse({ url: buildKissUrl(sessionId, SSE_TRANSPORT_MODE_LIVE) });
        }
        return true;
    }

    /** The params a feed control may carry: flat scalars only, nulls dropped. */
    function flatStreamParams(params) {
        var out = {};
        if (params) {
            for (var k in params) {
                if (!Object.prototype.hasOwnProperty.call(params, k)) {
                    continue;
                }
                var v = params[k];
                if (v === null || v === undefined) {
                    continue;
                }
                if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                    out[k] = v;
                }
            }
        }
        return out;
    }

    /**
     * Feed control goes to HUG — `{"stream": {op, feed, params, session,
     * subscriptionId}}` — and only acknowledges; every frame arrives on KISS.
     * op: subscribe | view | unsubscribe. Best-effort: a reconnect re-subscribes.
     */
    function postStreamControl(op, feed, params, sessionId, subscriptionId, patches) {
        if (typeof fetch !== 'function') {
            return;
        }
        var stream = { op: op, feed: feed, session: sessionId, subscriptionId: subscriptionId };
        // The subscriber applies keyed patches (ui.collection.patch).
        if (op === 'subscribe' && patches === true) {
            stream.patches = true;
        }
        if (op !== 'unsubscribe') {
            stream.params = flatStreamParams(params);
        }
        try {
            hug({ stream: stream }, { keepalive: true })
                .catch(function () { /* best-effort; reconnect re-subscribes */ });
        } catch (postErr) { /* ignore */ }
    }

    /**
     * Subscribe a feed to the shared KISS connection.
     *   feedRef = { feed } — the feed's route name (its OPTIONS contract `name`),
     *   params = feed query params (e.g. { ctx }),
     *   onFrame(frame) = called with each demuxed frame body,
     *   onUnavailable(paused) = optional; there is no stream to listen on and
     *   the caller pulls. `paused` is false when the page's KISS stream failed
     *   before it ever connected and this subscription is dropped, true when
     *   the server refused this feed (asked for again on a reconnect) or
     *   the page navigated to has no session and the subscription waits,
     *   onResumed() = optional; the first frame of a paused feed that was asked
     *   for again, on this page or a later one: the
     *   subscription is live on it again.
     * Returns { degraded, subscriptionId, view(params), unsubscribe() }. When
     * `degraded` is true the page has no KISS session — the caller pulls.
     * `subscriptionId` is the id the feed rides now: a navigation that moves
     * it to another page's session gives it a new one (rehomeSubscriptions).
     */
    function sseSubscribe(feedRef, params, onFrame, onUnavailable, onResumed) {
        var noop = { degraded: true, subscriptionId: null, view: function () {}, unsubscribe: function () {} };
        var sessionId = readPageSseSessionId();
        if (sessionId === null || typeof EventSource !== 'function' || typeof fetch !== 'function'
            || !feedRef || typeof feedRef.feed !== 'string' || feedRef.feed === ''
            || typeof onFrame !== 'function') {
            return noop;
        }

        ensureKissOpen(sessionId);

        var patches = feedRef.patches === true;
        // `id` is read from the entry on every use: a rehome replaces it.
        var s = { id: mintHexPrefixedId('sse_', 16) /* sse_<32hex> */, feed: feedRef.feed, params: params || {}, onFrame: onFrame, onUnavailable: onUnavailable, onResumed: onResumed, patches: patches, session: sessionId };
        SSE_SUBSCRIPTIONS[s.id] = s;
        postStreamControl('subscribe', feedRef.feed, params, sessionId, s.id, patches);

        return {
            degraded: false,
            get subscriptionId() { return s.id; },
            view: function (nextParams) {
                if (SSE_SUBSCRIPTIONS[s.id] !== s) {
                    return;
                }
                // A reconnect re-subscribes with the CURRENT view, not the first one.
                s.params = nextParams || {};
                if (s.session !== null) {
                    postStreamControl('view', s.feed, s.params, s.session, s.id);
                }
            },
            unsubscribe: function () {
                if (SSE_SUBSCRIPTIONS[s.id] !== s) {
                    return;
                }
                delete SSE_SUBSCRIPTIONS[s.id];
                if (s.session !== null) {
                    postStreamControl('unsubscribe', feedRef.feed, null, s.session, s.id);
                }
            }
        };
    }

    /**
     * A live KISS stream of this session was refused: its feeds pause (each
     * pulls once) and the plain live stream is opened again after a wait. A
     * refusal while a wait is already running (a feed subscribed in the
     * meantime, or a tab that came to the front, opened it at once) only
     * pauses: the waits come to their end whatever else asks. A wait that ends
     * while another live stream of the session is still opening leaves it to
     * that one. After the last wait every feed stops for good and the page
     * hears it.
     */
    function refusedKissStream(sessionId, refusedUrl) {
        var url = buildKissUrl(sessionId, SSE_TRANSPORT_MODE_LIVE);
        // The page's first stream may have had another url (its deferred
        // parts): the plain one goes on from where that one was.
        [SSE_LAST_CONNECTED_AT, SSE_WAS_LIVE, SSE_LAST_REPLAY_ID].forEach(function (kept) {
            if (kept[refusedUrl]) kept[url] = kept[refusedUrl];
        });
        pauseSubscriptions();
        var retry = KISS_RETRY[sessionId]
            || (KISS_RETRY[sessionId] = { attempts: 0, timer: null, from: SSE_LAST_CONNECTED_AT[url] ? 0 : KISS_RETRY_NEVER_OPEN });
        if (retry.timer !== null) {
            return;
        }
        if (retry.from + retry.attempts >= KISS_RETRY_WAITS_MS.length) {
            delete KISS_RETRY[sessionId];
            failAllSubscriptions();
            emitTransportEvent('semitexa:ui-sse:unavailable', { url: url, retrying: false, attempts: retry.attempts });
            if (typeof console !== 'undefined' && console.warn) {
                console.warn('[semitexa-ui] the live stream was refused ' + (retry.attempts + 1) + ' times; live updates are off until the page is reloaded.');
            }
            return;
        }
        var delay = jittered(KISS_RETRY_WAITS_MS[retry.from + retry.attempts]);
        emitTransportEvent('semitexa:ui-sse:unavailable', { url: url, retrying: true, attempts: retry.attempts, retryInMs: delay });
        if (retry.attempts === 0 && typeof console !== 'undefined' && console.warn) {
            console.warn('[semitexa-ui] the live stream was refused; the page pulls its feeds and opens the stream again in ' + Math.round(delay / 1000) + ' s.');
        }
        retry.timer = setTimeout(function () {
            retry.timer = null;
            retry.attempts++;
            openKissAgain(sessionId);
        }, delay);
    }

    /** Ask for a refused live stream again, unless another one of its session is opening. */
    function openKissAgain(sessionId) {
        if (!hasLiveSseConnection(sessionId)) {
            attachSse({ url: buildKissUrl(sessionId, SSE_TRANSPORT_MODE_LIVE) });
        }
    }

    /** No refused live stream of this session waits to be opened again. */
    function endKissWait(sessionId) {
        if (KISS_RETRY[sessionId]) clearTimeout(KISS_RETRY[sessionId].timer);
        delete KISS_RETRY[sessionId];
    }

    /** The page is live itself, or a feed of it rides the live stream of its session. */
    function pageNeedsLive(sessionId) {
        return sessionId === readPageSseSessionId()
            && (readPageTransportMode() === SSE_TRANSPORT_MODE_LIVE || Object.keys(SSE_SUBSCRIPTIONS).length > 0);
    }

    /** A wait up to a fifth shorter or longer. */
    function jittered(ms) {
        return Math.round(ms * (0.8 + 0.4 * Math.random()));
    }

    /** The session id a KISS url addresses, or null. */
    function kissSessionOf(url) {
        var match = /[?&]session_id=([^&]+)/.exec(url);
        if (match === null) {
            return null;
        }
        try {
            return decodeURIComponent(match[1]);
        } catch (decodeErr) {
            return null;
        }
    }

    /** The page's KISS stream cannot open: every subscription falls back to pull. */
    function failAllSubscriptions() {
        var ids = Object.keys(SSE_SUBSCRIPTIONS);
        for (var i = 0; i < ids.length; i++) {
            var s = SSE_SUBSCRIPTIONS[ids[i]];
            delete SSE_SUBSCRIPTIONS[ids[i]];
            if (s && typeof s.onUnavailable === 'function') {
                try { s.onUnavailable(false); } catch (cbErr) { reportCallbackError(cbErr); /* one feed must not break the rest */ }
            }
        }
    }

    /**
     * Re-POST every active subscribe (same ids) after the shared connection reconnects.
     *
     * A feed still on another page's session is left alone: a navigation is
     * under way and rehomeSubscriptions(), deferred behind the swap, moves it
     * under a new id. Given this session here, it would keep its old id, the
     * rehome would find nothing to move, and the server would refuse the id
     * as the old session's. A paused feed (no session) resumes as before.
     */
    function resubscribeAll() {
        var sessionId = readPageSseSessionId();
        if (sessionId === null) {
            return;
        }
        for (var id in SSE_SUBSCRIPTIONS) {
            if (Object.prototype.hasOwnProperty.call(SSE_SUBSCRIPTIONS, id)) {
                var s = SSE_SUBSCRIPTIONS[id];
                if (s.session !== null && s.session !== sessionId) {
                    continue;
                }
                // Paused because this session's live stream was refused: another
                // stream's reconnect (a drain) is not the live one. Marked live
                // here it would never hear onResumed, and the live connect that
                // ends the wait would find nothing paused to move.
                if (s.session === null && KISS_RETRY[sessionId]) {
                    continue;
                }
                // Asked for, not live yet: the consumer keeps pulling until a frame says the server has it.
                s.resuming = s.resuming === true || s.session === null;
                s.refused = false;
                s.session = sessionId;
                postStreamControl('subscribe', s.feed, s.params, sessionId, id, s.patches === true);
            }
        }
    }

    /**
     * Move the feeds a navigation left standing onto the new page's session.
     *
     * A feed in the chrome survives the swap, and the stream it rode just
     * closed. Called once the swap's removals have run, so what is still here
     * is what stayed. A page with no session has no stream to offer: pull.
     *
     * Each moved feed subscribes under a NEW id. An id belongs to the session
     * that subscribed it, and the server holds the old page's subscription
     * until that page's stream is seen closed (up to a heartbeat later): the
     * same id from another session is refused there as someone else's.
     */
    function rehomeSubscriptions() {
        var sessionId = readPageSseSessionId();
        if (sessionId === null) {
            pauseSubscriptions();
            return;
        }
        var stale = Object.keys(SSE_SUBSCRIPTIONS).filter(function (id) {
            return SSE_SUBSCRIPTIONS[id].session !== sessionId;
        });
        if (stale.length === 0) {
            return;
        }
        ensureKissOpen(sessionId);
        stale.forEach(function (id) {
            var s = SSE_SUBSCRIPTIONS[id];
            delete SSE_SUBSCRIPTIONS[id];
            s.id = mintHexPrefixedId('sse_', 16);
            s.resuming = s.resuming === true || s.session === null; // live with its first frame
            s.refused = false;
            SSE_SUBSCRIPTIONS[s.id] = s;
            s.session = sessionId;
            postStreamControl('subscribe', s.feed, s.params, sessionId, s.id, s.patches === true);
        });
    }

    /** A page with no session: a component kept across it pulls until a live page comes back. */
    function pauseSubscriptions() {
        Object.keys(SSE_SUBSCRIPTIONS).forEach(function (id) {
            var s = SSE_SUBSCRIPTIONS[id];
            if (s.session === null) {
                return;
            }
            s.session = null;
            s.resuming = false; // a frame still on its way does not bring back the stream
            if (typeof s.onUnavailable === 'function') {
                try { s.onUnavailable(true); } catch (cbErr) { reportCallbackError(cbErr); }
            }
        });
    }

    /** A feed's own error frame that refuses its subscribe; any other is an error of a feed that is live. */
    function isRefusal(parsed) {
        return (parsed._type === 'ui.collection.error' || parsed._type === 'ui.document.error')
            && typeof parsed.error === 'string' && parsed.error.indexOf('subscribe_') === 0;
    }

    /**
     * The server refused one feed's subscribe (`ui.error`, or the feed's own
     * error type with a `subscribe_*` reason): it holds no
     * subscription under that id, so no frame will come. That feed pauses and
     * pulls; the others stay live. It is asked for again when the stream
     * reconnects: the reason may be over by then (a database that was down, a
     * page at its limit of live feeds).
     */
    function refusedSubscription(parsed) {
        var sid = parsed.streaming_id;
        if (typeof sid !== 'string' || !Object.prototype.hasOwnProperty.call(SSE_SUBSCRIPTIONS, sid)) {
            return;
        }
        var s = SSE_SUBSCRIPTIONS[sid];
        if (s.refused === true) {
            return;
        }
        // Its session stays: a second subscribe may be on its way, and what the
        // consumer says meanwhile (a new view, goodbye) must reach that one.
        s.refused = true;
        s.resuming = s.session !== null; // over a drain there is no live stream for the next rows
        if (typeof console !== 'undefined' && console.warn) {
            console.warn('[semitexa-ui] the server refused a live feed (' + String(parsed.error || 'no reason given') + '); it is asked for again when the stream reconnects: ' + s.feed);
        }
        if (typeof s.onUnavailable === 'function') {
            try { s.onUnavailable(true); } catch (cbErr) { reportCallbackError(cbErr); }
        }
    }

    /** Report a consumer's exception without unwinding the caller (the demux loop). */
    function reportCallbackError(err) {
        if (typeof window !== 'undefined' && typeof window.reportError === 'function') {
            window.reportError(err);
            return;
        }
        setTimeout(function () { throw err; }, 0);
    }

    /** Route a demuxed data frame to its subscription callback. True iff handled. */
    function routeSubscriptionFrame(parsed) {
        if (!parsed || typeof parsed._type !== 'string') {
            return false;
        }
        if (SSE_DATA_FRAME_TYPE_LIST.indexOf(parsed._type) === -1) {
            return false;
        }
        var sid = parsed.streaming_id;
        if (typeof sid !== 'string' || !SSE_SUBSCRIPTIONS[sid]) {
            return false;
        }
        var s = SSE_SUBSCRIPTIONS[sid];
        var refused = isRefusal(parsed);
        if (s.resuming === true && !refused) {
            s.resuming = false;
            s.refused = false;
            if (typeof s.onResumed === 'function') {
                try { s.onResumed(); } catch (resumeErr) { reportCallbackError(resumeErr); }
            }
        }
        try {
            s.onFrame(parsed);
        } catch (cbErr) {
            // A consumer callback must never break the demux loop, but its
            // failure must still be seen: swallowed, a grid that threw while
            // drawing rows sat in 'loading' with nothing in the console.
            reportCallbackError(cbErr);
        }
        if (refused) {
            refusedSubscription(parsed);
        }
        return true;
    }

    if (typeof document !== 'undefined' && document.addEventListener) {
        // The shared connection's reconnect (a gap-detected re-`connected`) re-arms
        // every subscription server-side with the same id. Once is enough: the
        // dead connection's late teardown reaps only what it subscribed before
        // this one opened (semitexa/ssr, SseWorkerTables::supersededAt()).
        document.addEventListener('semitexa:ui-sse:reconnected', function () {
            resubscribeAll();
        }, false);
    }

    /**
     * Read the canonical transport mode the server-side helper baked
     * into `<meta name="semitexa-ui-transport-mode">`. The server-side
     * policy (PlatformUiTransportModePolicy) already enforces the
     * allow-list and resolves the default — we re-validate on the
     * client purely as defence-in-depth so a hand-edited meta cannot
     * smuggle a non-allow-listed mode into the KISS URL.
     *
     * Unknown / missing values fall back to drain. That is the safe
     * default for public/guest pages: the runtime will not open a
     * long-lived EventSource on DOMContentLoaded.
     */
    function readPageTransportMode() {
        if (!document.querySelector) {
            return SSE_TRANSPORT_MODE_DRAIN;
        }
        var meta = document.querySelector(
            'meta[name="' + SSE_TRANSPORT_MODE_META_NAME + '"]'
        );
        if (!meta || !meta.getAttribute) {
            return SSE_TRANSPORT_MODE_DRAIN;
        }
        var raw = meta.getAttribute('content');
        if (raw === SSE_TRANSPORT_MODE_LIVE) {
            return SSE_TRANSPORT_MODE_LIVE;
        }
        if (raw === SSE_TRANSPORT_MODE_DRAIN) {
            return SSE_TRANSPORT_MODE_DRAIN;
        }
        if (typeof console !== 'undefined' && console.warn) {
            console.warn(
                '[semitexa-ui] unknown transport mode meta value; falling back to drain'
            );
        }
        return SSE_TRANSPORT_MODE_DRAIN;
    }

    /** The language of the page; '' where it names none. The server takes one the site supports. */
    function readPageLocale() {
        var meta = document.querySelector && document.querySelector('meta[name="' + SSE_LOCALE_META_NAME + '"]');
        return (meta && meta.getAttribute && meta.getAttribute('content')) || '';
    }

    // The deferred manifest arrives as a <script type="application/json"> data
    // block, not as an executable assignment — an inline assignment needs a
    // nonce under a strict script-src and fails silently without one. This is
    // the same reader semitexa-ssr's own runtime carries; both memoize onto
    // window.__SSR_DEFERRED, so load order between the two does not matter and
    // the parse happens once. Deliberately duplicated rather than imported:
    // that runtime is a classic script, and this one must not depend on it
    // having run.
    function readDeferredManifest() {
        if (typeof window === 'undefined' || typeof document === 'undefined') return null;
        // `document.scripts`, not a selector. The LAST block is the one the
        // server treats as authoritative — a response can append an updated
        // manifest after an earlier one is already in the document — and this
        // file is under a rule that no querySelectorAll may run against
        // `document`. A live collection walked backwards answers the same
        // question with no selector at all.
        if (!document.scripts) return window.__SSR_DEFERRED || null;
        var el = null;
        for (var i = document.scripts.length - 1; i >= 0; i--) {
            var candidate = document.scripts[i];
            if (candidate.type === 'application/json' && candidate.hasAttribute('data-ssr-deferred-manifest')) {
                el = candidate;
                break;
            }
        }
        // The ELEMENT decides, and the memo only saves re-parsing it. A shell
        // navigation swaps regions without replacing `window`, so returning the
        // memo first handed the new page the previous one's requestId, session
        // and bind token — and its skeletons then waited for frames addressed
        // to a request that had already finished.
        if (el && window.__SSR_DEFERRED_EL === el && window.__SSR_DEFERRED) {
            return window.__SSR_DEFERRED;
        }
        if (!el) {
            window.__SSR_DEFERRED = null;
            window.__SSR_DEFERRED_EL = null;
            return null;
        }
        var parsed;
        try {
            parsed = JSON.parse(el.textContent || '');
        } catch (e) {
            return null;
        }
        if (!parsed || typeof parsed !== 'object') return null;
        window.__SSR_DEFERRED = parsed;
        window.__SSR_DEFERRED_EL = el;
        return parsed;
    }

    function buildKissUrl(sessionId, mode, withDeferred) {
        var url = '/__semitexa_kiss?session_id=' + encodeURIComponent(sessionId)
            + '&mode=' + encodeURIComponent(mode);
        // The address has no language of its own: without this a feed of a page at /uk/...
        // sent its rows in the default one.
        var locale = readPageLocale();
        if (locale !== '') {
            url += '&locale=' + encodeURIComponent(locale);
        }
        // Unify the deferred-SSR stream into this connection: when the page
        // emitted deferred placeholders, append the one-shot deferred request
        // id so the server streams the deferred slots over the SAME connection
        // (regardless of mode) before it drains/holds per the transport mode.
        // The id is consumed server-side, so it only ever rides the initial
        // open (withDeferred): a later drain or live stream built with it carried
        // a request that expires after 120 s, and a stream whose bind token no
        // longer matches is refused before its queued answers are sent. Pages
        // with no deferred content have no window.__SSR_DEFERRED and get a plain
        // session+mode URL either way.
        var deferred = withDeferred === true ? readDeferredManifest() : null;
        if (deferred && typeof deferred.requestId === 'string' && deferred.requestId !== '') {
            url += '&deferred_request_id=' + encodeURIComponent(deferred.requestId);
        }
        return url;
    }

    // De-dupe state for the drain-on-demand listener. Without this
    // a second qualifying `semitexa:ui-event:dispatched` (a second
    // form submit during the same page lifetime) would attempt to
    // re-attach — attachSse's same-URL dedupe already prevents a
    // second EventSource, but bailing out here avoids the wasted
    // closure work and keeps the wire log clean.
    var drainOnDemandArmed = false;
    var drainOnDemandOpened = false;
    // Streamed answers that arrived while a drain was already open, or that a
    // refused one did not bring: the server may have queued them just as that
    // drain was closing, so a close with any outstanding reopens once. Without
    // this a drain page received only its FIRST streamed answer — every later
    // one waited on the server for good.
    var drainOutstanding = 0;

    function openDrain() {
        drainOnDemandOpened = true;
        drainOutstanding = 0;
        // Read at each use: the listeners below outlive the page that armed them.
        attachSse({ url: buildKissUrl(readPageSseSessionId(), SSE_TRANSPORT_MODE_DRAIN) });
    }

    /** No drain of this page waits to be opened again. */
    function endDrainWait() {
        if (DRAIN_RETRY !== null) clearTimeout(DRAIN_RETRY.timer);
        DRAIN_RETRY = null;
    }

    /**
     * A drain of the page was refused (a 429, a 502) or never connected. Left
     * at that, it took every later answer of the page with it: a drain was
     * thought to be open. The next answer opens one at once, and what this one
     * was to bring is asked for again after a wait; after the last wait the
     * page says that it is behind. The page's first drain brings its deferred
     * parts, which semitexa-twig.js asks for over HTTP when they do not come:
     * it is asked for again only for an answer that waited on it.
     */
    function refusedDrain(url) {
        if (!drainOnDemandArmed || kissSessionOf(url) !== readPageSseSessionId()) {
            return; // whoever attached it owns it
        }
        if (url.indexOf('deferred_request_id=') === -1) {
            drainOnDemandOpened = false;
            drainOutstanding++;
        }
        if (drainOutstanding === 0 || (DRAIN_RETRY !== null && DRAIN_RETRY.timer !== null)) {
            return;
        }
        var retry = DRAIN_RETRY || (DRAIN_RETRY = { attempts: 0, timer: null });
        if (retry.attempts >= DRAIN_RETRY_WAITS_MS.length) {
            DRAIN_RETRY = null;
            emitTransportEvent('semitexa:ui-sse:unavailable', { url: url, retrying: false, attempts: retry.attempts });
            announceStreamExpired(url);
            return;
        }
        var delay = jittered(DRAIN_RETRY_WAITS_MS[retry.attempts]);
        emitTransportEvent('semitexa:ui-sse:unavailable', { url: url, retrying: true, attempts: retry.attempts, retryInMs: delay });
        retry.timer = setTimeout(function () {
            retry.timer = null;
            retry.attempts++;
            openDrainAgain();
        }, delay);
    }

    /** Ask for a refused drain again, unless an answer has opened one since. */
    function openDrainAgain() {
        if (!drainOnDemandOpened) {
            openDrain();
        }
    }

    function armDrainOnDemand() {
        if (drainOnDemandArmed) {
            return;
        }
        drainOnDemandArmed = true;
        document.addEventListener('semitexa:ui-sse:close', function (ev) {
            var url = ev && ev.detail ? ev.detail.url : '';
            if (typeof url !== 'string' || url.indexOf('mode=' + SSE_TRANSPORT_MODE_DRAIN) === -1) {
                return;
            }
            drainOnDemandOpened = false;
            endDrainWait();
            if (drainOutstanding > 0) {
                openDrain();
            }
        }, false);
        document.addEventListener('semitexa:ui-event:dispatched', function (ev) {
            var detail = ev && ev.detail ? ev.detail : null;
            if (!detail || !detail.response || typeof detail.response !== 'object') {
                return;
            }
            // The dispatcher emits `streamedPatchCount` /
            // `streamedStateCount` only when at least one patch or a
            // whole-component state frame was published over the
            // canonical stream; absent / zero on both means we already
            // received the response inline and there is nothing to drain.
            var streamedPatches = detail.response.streamedPatchCount;
            var streamedState = detail.response.streamedStateCount;
            var streamed = (typeof streamedPatches === 'number' ? streamedPatches : 0)
                         + (typeof streamedState === 'number' ? streamedState : 0);
            if (streamed <= 0) {
                return;
            }
            // A page navigated to since: a live one already has its stream, and
            // one with no session has nothing to drain.
            if (readPageSseSessionId() === null || readPageTransportMode() === SSE_TRANSPORT_MODE_LIVE) {
                return;
            }
            // A drain already open for this page, its first deferred one included,
            // delivers the answer, or its close reopens one: a second drain beside
            // it would take the session over and cancel the deferred slots it is
            // still rendering (its URL differs, so attachSse would not merge them).
            if (drainOnDemandOpened || hasDrainSseConnection(readPageSseSessionId())) {
                drainOutstanding += streamed;
                return;
            }
            openDrain();
        }, false);
    }

    /** The session this runtime's page streams address, so a navigation can close them. */
    var pageStreamSession = null;

    function maybeAutoOpenSse() {
        pageStreamSession = readPageSseSessionId();
        if (window.SEMITEXA_UI_DISABLE_AUTOATTACH === true) {
            return;
        }
        // No `parsedManifests.length > 0` gate here — see the function
        // docblock above. The session-id meta tag IS the opt-in.
        if (typeof EventSource !== 'function') {
            return;
        }
        var sessionId = readPageSseSessionId();
        if (sessionId === null) {
            return;
        }
        var mode = readPageTransportMode();
        var deferred = readDeferredManifest();
        var hasDeferred = !!(deferred
            && typeof deferred.requestId === 'string'
            && deferred.requestId !== '');
        if (mode === SSE_TRANSPORT_MODE_LIVE || hasDeferred) {
            // Single EventSource owner per page. Open eagerly when the page is
            // live (holds the stream open for the lifetime of the view) OR has
            // deferred placeholders to fill (buildKissUrl appends the deferred
            // request id, so the deferred slots stream over this connection).
            // A live page drains deferred then stays open for UI events; a
            // drain page with deferred drains the deferred slots then closes
            // (server keepChannelOpen=false in drain). attachSse de-dupes by
            // URL so a second attach to the same unified URL is a no-op.
            if (hasDeferred && typeof deferred.bindToken === 'string' && deferred.bindToken !== '') {
                // The server's deferred admit (bind-token gate) requires this
                // cookie whenever deferred_request_id is sent — set it before
                // opening so the unified connection is admitted. Previously the
                // deferred-SSR runtime (semitexa-twig.js) set it, but it no
                // longer opens its own stream when this runtime owns the page.
                document.cookie = 'semitexa_ssr_bind_' + deferred.requestId + '='
                    + encodeURIComponent(deferred.bindToken)
                    + '; Path=/; Max-Age=86400; SameSite=Lax';
            }
            attachSse({
                url: buildKissUrl(sessionId, mode, true)
            });
            if (mode === SSE_TRANSPORT_MODE_DRAIN) {
                // A drain page's first stream closes once its deferred slots
                // are sent. Without the listeners a streamed answer after that
                // stayed queued: nothing opened another drain. An answer while
                // the first drain is open is counted, and its close reopens one.
                armDrainOnDemand();
            }
            return;
        }
        // Drain mode with NO deferred content: do NOT open an EventSource on
        // DOMContentLoaded. Arm a one-shot listener that opens the drain stream
        // only when a canonical UI event reports streamedPatchCount > 0. The
        // server flushes the queue + emits `event: close`, and the close-event
        // handler below tears the EventSource down, so there is no long-lived
        // connection for public/guest pages.
        armDrainOnDemand();
    }

    /**
     * Close the streams of the page that just left, and what is kept per url.
     *
     * No `semitexa:ui-sse:close`: that means the server finished a stream, and
     * its listener reopens one. A stream of another session is not the page's:
     * a caller that attached one itself owns closing it.
     */
    function closePageStreams() {
        if (pageStreamSession === null) {
            return;
        }
        var addressed = 'session_id=' + encodeURIComponent(pageStreamSession) + '&';
        var entries = ATTACHED_SSE_CONNECTIONS.slice();
        for (var i = 0; i < entries.length; i++) {
            var url = entries[i].url;
            if (url.indexOf(KISS_PATH) === -1 || url.indexOf(addressed) === -1) {
                continue;
            }
            try { entries[i].source.close(); } catch (e) { /* ignore */ }
            ATTACHED_SSE_CONNECTIONS.splice(ATTACHED_SSE_CONNECTIONS.indexOf(entries[i]), 1);
            delete SSE_LAST_CONNECTED_AT[url];
            delete SSE_WAS_LIVE[url];
            delete SSE_LAST_REPLAY_ID[url];
        }
        // A refused stream waiting to be opened again belongs to this page too.
        endKissWait(pageStreamSession);
        endDrainWait();
    }

    /**
     * A shell navigation brought a new page without a load, and a stream is a
     * page's: every render mints its own session, its components publish to
     * that one, and its deferred slots wait on it. Opening runs only at load
     * otherwise, so the new page got no stream at all.
     */
    function followPageSwap() {
        closePageStreams();
        if (frameBacklog !== null) frameBacklog = {};
        drainOnDemandOpened = false;
        drainOutstanding = 0;
        maybeAutoOpenSse();
        setTimeout(rehomeSubscriptions, 0);
    }

    /**
     * Revive any non-OPEN canonical SSE connection when the tab regains
     * focus. Background tabs are throttled by the browser, so a stream that
     * died while hidden may be stuck in CONNECTING (slow native reconnect)
     * or CLOSED. On `visible` we deterministically close and re-open each
     * attached connection that is not OPEN, through the same attachSse path
     * — the server answers with a fresh `connected` frame, which the
     * listener above turns into a `semitexa:ui-sse:reconnected` signal.
     *
     * Healthy (OPEN) connections are left untouched. Cleanly-drained
     * one-shot streams are already removed from ATTACHED_SSE_CONNECTIONS by
     * their `close` handler, so they are never revived here. A refused one
     * that waits to be opened again is opened now: somebody looks at the page.
     * Its wait runs on beside that: ended here, it would begin anew with each
     * return to the tab, and the page would never say that it is behind.
     */
    function reviveSseConnections() {
        if (typeof EventSource !== 'function') {
            return;
        }
        var OPEN = (typeof EventSource.OPEN === 'number') ? EventSource.OPEN : 1;
        // Snapshot — we mutate ATTACHED_SSE_CONNECTIONS while iterating.
        var entries = ATTACHED_SSE_CONNECTIONS.slice();
        for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            var readyState = (entry && entry.source) ? entry.source.readyState : 2;
            if (readyState === OPEN) {
                continue;
            }
            try { entry.source.close(); } catch (e) { /* ignore */ }
            var idx = ATTACHED_SSE_CONNECTIONS.indexOf(entry);
            if (idx >= 0) {
                ATTACHED_SSE_CONNECTIONS.splice(idx, 1);
            }
            // attachSse de-dupes by url; we removed the dead entry first, so
            // a fresh EventSource opens for the same url.
            attachSse({ url: entry.url });
        }
        Object.keys(KISS_RETRY).forEach(openKissAgain);
        if (DRAIN_RETRY !== null) {
            openDrainAgain();
        }
    }

    if (typeof document.addEventListener === 'function') {
        document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible') {
                reviveSseConnections();
            }
        });
        document.addEventListener('semitexa:navigation:swapped', followPageSwap);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () {
            scan();
            startObserver();
            maybeAutoAttachTransport();
            maybeAutoOpenSse();
        });
    } else {
        scan();
        startObserver();
        maybeAutoAttachTransport();
        maybeAutoOpenSse();
    }
})();

/*
 * ESM surface — importable as 'platform-ui/events'. Same objects the
 * window.SemitexaUi API exposes (the window surface stays until every
 * consumer of the shared KISS manager imports this module instead).
 */
const __events = window.SemitexaUi;
export const version = __events.version;
export const scan = __events.scan;
export const manifests = __events.manifests;
export const onCapture = __events.onCapture;
export const dispatch = __events.dispatch;
export const transport = __events.transport;
export const sse = __events.sse;
export const forms = __events.forms;
export const morph = __events.morph;
