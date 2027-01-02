/**
 * grid-runtime-v2.js — One Way Phase 3: the metadata-driven grid runtime.
 *
 * Boots every `[data-ui-grid-v2]` shell on the page. The shell carries ONLY
 * an endpoint pointer (`data-ui-grid-endpoint`) plus optional page-local
 * bits (actions, empty message) — there is NO server-projected JSON bundle.
 * The runtime calls `OPTIONS endpoint`, reads the route contract
 * (`input` / `collection` / `output` / optional `ui` blocks) and builds the
 * whole grid from it: columns, sort affordances, filter inputs, search box,
 * per-page selector and pager. Data flows over plain JSON pull
 * (`GET endpoint?q&sort&filter&page|cursor&perPage` →
 * `{data, meta.pagination}`).
 *
 * One Way Phase 4 — SSE transport on the SAME canonical envelope. When the
 * contract advertises `modes: [... 'sse']`, the grid rides the page's ONE
 * KISS stream (openFeedChannel, platform-ui/core):
 *   - subscribes through HUG by the contract's route `name`;
 *   - renders every `ui.collection.data` frame through the SAME render()
 *     path as a pull body (the frame IS the canonical `{data, meta}`
 *     envelope, `_type` aside);
 *   - sends a view change as the COMPLETE canonical view through HUG
 *     (`op: view`); fresh rows arrive on KISS, never on the POST;
 *   - pulls the feed's plain JSON GET when the page has no KISS session.
 *
 * Hard client rules (One Way design §1.5 / Phase 2 lessons):
 *   - pagination branches on `meta.pagination.mode` ('page' vs 'cursor'),
 *     never on the presence of `nextCursor`;
 *   - page-number affordances are rendered ONLY in 'page' mode — cursor
 *     mode gets Previous (client-side trail) / Next only;
 *   - any change to sort, filter, search or page size drops the cursor and
 *     resets to the first view (cursor tokens are fingerprint-bound);
 *   - the OPTIONS contract is cached in sessionStorage keyed by endpoint
 *     and revalidated with If-None-Match (the server replies 304);
 *   - every non-GET request echoes the `XSRF-TOKEN` cookie back as
 *     `X-CSRF-Token` (CsrfListener gates unsafe methods for authenticated
 *     sessions) — view changes are GETs in JSON mode, so in practice this
 *     covers action invocations and the OPTIONS revalidation is harmless;
 *   - all row/contract values reach the DOM via textContent only.
 */
// ES module: CSRF plumbing + the live-feed transport arrive through the
// import map ('platform-ui/core' -> fingerprinted URL); the import graph
// guarantees the core is initialized before this executes.
import { withCsrf, openFeedChannel, mount, localeOf, wordsOf as wordsIn } from 'platform-ui/core';

(function () {
    'use strict';

    window.SemitexaUi = window.SemitexaUi || {};
    if (window.SemitexaUi.gridV2) return;

    var CONTRACT_CACHE_PREFIX = 'semitexa:ui-grid-contract:';
    var DEFAULT_PAGE_WINDOW = 7;

    // ------------------------------------------------------------------
    // Contract loading — sessionStorage cache keyed by endpoint, ETag
    // revalidation via If-None-Match / 304.
    // ------------------------------------------------------------------
    function readCachedContract(endpoint) {
        try {
            var raw = sessionStorage.getItem(CONTRACT_CACHE_PREFIX + endpoint);
            if (!raw) return null;
            var parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || !parsed.contract) return null;
            return parsed;
        } catch (e) {
            return null;
        }
    }

    function writeCachedContract(endpoint, etag, contract) {
        try {
            sessionStorage.setItem(
                CONTRACT_CACHE_PREFIX + endpoint,
                JSON.stringify({ etag: etag || '', contract: contract })
            );
        } catch (e) { /* quota / private mode — cache is best-effort */ }
    }

    function loadContract(endpoint) {
        var cached = readCachedContract(endpoint);
        var headers = withCsrf('OPTIONS', {});
        if (cached && cached.etag) headers['If-None-Match'] = cached.etag;
        return fetch(endpoint, {
            method: 'OPTIONS',
            headers: headers,
            credentials: 'same-origin',
        }).then(function (res) {
            // Read the (empty) 304 body before answering from the cache: a
            // response left unread is torn down as an aborted request, which
            // every reload of a grid page then reported as a failed OPTIONS.
            if (res.status === 304 && cached) return res.text().then(function () { return cached.contract; });
            if (!res.ok) throw new Error('contract fetch failed (' + res.status + ')');
            return res.json().then(function (contract) {
                writeCachedContract(endpoint, res.headers.get('ETag'), contract);
                return contract;
            });
        });
    }

    // ------------------------------------------------------------------
    // Contract → presentation derivation (One Way design §1.2, option c:
    // smart defaults from `output`, the optional `ui` block overrides).
    // ------------------------------------------------------------------
    function humanizeFieldName(name) {
        var spaced = String(name)
            .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
            .replace(/[_-]+/g, ' ')
            .toLowerCase();
        return spaced.charAt(0).toUpperCase() + spaced.slice(1);
    }

    function deriveColumns(contract) {
        var output = contract.output || {};
        var outputFields = Array.isArray(output.fields) ? output.fields : [];
        var ui = contract.ui || {};
        var idField = typeof output.idField === 'string' ? output.idField : null;

        if (Array.isArray(ui.columns) && ui.columns.length > 0) {
            return ui.columns.map(function (col) {
                return {
                    field: String(col.field || ''),
                    label: typeof col.label === 'string' ? col.label : humanizeFieldName(col.field || ''),
                    format: typeof col.format === 'string' ? col.format : 'text',
                    variants: col.variants && typeof col.variants === 'object' ? col.variants : null,
                    labels: col.labels && typeof col.labels === 'object' ? col.labels : null,
                    href: typeof col.href === 'string' ? col.href : '',
                    pin: col.pin === 'start' || col.pin === 'end' || col.pin === 'none' ? col.pin : null,
                };
            });
        }

        return outputFields
            .filter(function (f) { return f && typeof f.name === 'string'; })
            .map(function (f) {
                var format = 'text';
                if (f.name === idField) format = 'mono';
                else if (/(At|_at)$/.test(f.name)) format = 'datetime';
                if (f.kind === 'ref_one' && typeof f.href === 'string' && f.href !== '') {
                    format = 'link';
                }
                return {
                    field: f.name,
                    label: humanizeFieldName(f.name),
                    format: format,
                    variants: null,
                    href: typeof f.href === 'string' ? f.href : '',
                    pin: null,
                };
            });
    }

    // The columns that stay in sight while the rest scrolls (css/pinned-columns.css), counted from the
    // edge each stays at. Unless a column says otherwise: the first one that tells the rows apart, which
    // an id drawn as an id does to nobody, with the checkboxes before it, and the actions at the end.
    function pinsOf(columns, idField, selectable, hasActions) {
        var first = columns.length > 1 && columns[0].field === idField && columns[0].format === 'mono' ? 1 : 0;
        // A column that is the only one has nothing to stay beside.
        var alone = columns.length === 1 && !hasActions;
        var sides = columns.map(function (col, i) { return alone ? 'none' : col.pin || (i === first ? 'start' : 'none'); });
        var pins = { select: null, columns: sides.map(function () { return null; }), actions: null };
        var start = 0;
        var end = 0;
        if (selectable && sides.indexOf('start') >= 0) pins.select = 'start-' + (++start);
        sides.forEach(function (side, i) { if (side === 'start' && start < 4) pins.columns[i] = 'start-' + (++start); });
        if (hasActions) pins.actions = 'end-' + (++end);
        for (var i = sides.length - 1; i >= 0; i--) {
            if (sides[i] === 'end' && end < 3) pins.columns[i] = 'end-' + (++end);
        }
        return pins;
    }

    function defaultOperatorFor(operators) {
        if (!Array.isArray(operators) || operators.length === 0) return 'eq';
        if (operators.indexOf('contains') >= 0) return 'contains';
        if (operators.indexOf('eq') >= 0) return 'eq';
        return operators[0];
    }

    // ------------------------------------------------------------------
    // Safe styling primitives. Skin tokens only: an earlier set leaned on
    // --ui-action-primary and --ui-state-*-surface, which no skin defines, so
    // their light hex fallbacks always won — and controls without a background
    // took the browser's grey in dark mode.
    // ------------------------------------------------------------------
    var TH_STYLE = 'text-align:start;padding:0.5rem 0.75rem;font-size:0.8125rem;font-weight:500;';
    var TD_STYLE = 'padding:0.5rem 0.75rem;font-size:0.8125rem;';
    var BUTTON_STYLE = 'padding:0.25rem 0.625rem;border:1px solid var(--ui-border-subtle);background:var(--ui-surface-raised);border-radius:var(--ui-radius-sm);font-size:0.8125rem;cursor:pointer;color:inherit;';
    // One height for every control in the filter bar, the theme's, as components.css sizes its
    // controls: by padding alone a search input, a <select> and a button each took the height
    // their element type gives (37, 39 and 21 px against the theme's 38, measured 2026-11-17).
    var CONTROL_HEIGHT = 'box-sizing:border-box;height:var(--ui-control-height-md);';
    var INPUT_STYLE = CONTROL_HEIGHT + 'padding:0 0.75rem;border:1px solid var(--ui-border-subtle);border-radius:var(--ui-radius-sm);font-size:0.875rem;background:var(--ui-surface-raised);color:var(--ui-text-primary);';
    var BADGE_BASE = 'display:inline-block;padding:0.125rem 0.5rem;border-radius:999px;font-size:0.75rem;font-weight:600;line-height:1.4;';
    function toneBadge(tone) {
        return BADGE_BASE + 'background:color-mix(in oklab, var(' + tone + ') 13%, var(--ui-surface-raised));color:color-mix(in oklab, var(' + tone + ') 62%, var(--ui-text-primary));';
    }
    // Badge variants by tone (a field type's option tone); ok / warn / mute are
    // the older names, kept so existing contracts render as before.
    var BADGE_VARIANTS = {
        success: toneBadge('--ui-state-success'),
        warning: toneBadge('--ui-state-warning'),
        danger: toneBadge('--ui-state-danger'),
        info: toneBadge('--ui-state-info'),
        brand: toneBadge('--ui-accent-brand'),
        neutral: BADGE_BASE + 'background:var(--ui-surface-sunken);color:var(--ui-text-muted);',
    };
    BADGE_VARIANTS.ok = BADGE_VARIANTS.success;
    BADGE_VARIANTS.warn = BADGE_VARIANTS.warning;
    BADGE_VARIANTS.mute = BADGE_VARIANTS.neutral;
    var LINK_CELL_STYLE = 'color:var(--ui-accent-brand);text-decoration:underline;';
    var FORMAT_CELL_STYLES = {
        datetime: 'white-space:nowrap;',
        date: 'white-space:nowrap;',
        number: 'text-align:end;font-variant-numeric:tabular-nums;',
        boolean: 'text-align:center;',
        mono: 'font-family:var(--ui-font-mono);font-size:0.75rem;',
    };

    function el(tag, attrs, text) {
        var node = document.createElement(tag);
        if (attrs) {
            for (var key in attrs) {
                if (Object.prototype.hasOwnProperty.call(attrs, key) && attrs[key] !== null) {
                    node.setAttribute(key, attrs[key]);
                }
            }
        }
        if (typeof text === 'string') node.textContent = text;
        return node;
    }

    // Where a cell's content goes: into the cell, or, in a pinned column, into the box that keeps it from
    // taking the whole screen.
    function contentOf(cell, pin) {
        if (!pin) return cell;
        cell.setAttribute('ui-pin', pin);
        return cell.appendChild(el('div', { 'ui-pin-box': '' }));
    }

    // A stored moment (UTC ISO) or date, written in the page's language but
    // in UTC — the zone it was entered and stored in — with the zone shown and
    // the machine value kept in <time datetime>. The year is the stored one, as in the
    // calendar: Thai alone would count it from the Buddha. Unparseable values stay as written.
    function timeCell(value, format, locale) {
        var dateOnly = format === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(value);
        // Without a zone ("2026-05-31 06:39") a browser reads LOCAL time; stored
        // values are UTC, so say so before parsing.
        var zoneless = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value);
        var parsed = new Date(dateOnly ? value + 'T00:00:00Z' : (zoneless ? value.replace(' ', 'T') + 'Z' : value));
        if (isNaN(parsed.getTime())) return document.createTextNode(value);
        var options = dateOnly
            ? { calendar: 'gregory', dateStyle: 'medium', timeZone: 'UTC' }
            : { calendar: 'gregory', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' };
        var text;
        try { text = new Intl.DateTimeFormat(locale, options).format(parsed); } catch (e) { text = value; }
        return el('time', { datetime: value, title: value }, text);
    }

    function interpolateHref(template, row) {
        var href = template.replace(/\{([A-Za-z0-9_]+)\}/g, function (_m, field) {
            var value = row && row[field] != null ? String(row[field]) : '';
            return encodeURIComponent(value);
        });
        // Site-relative guard: only root-relative hrefs. Rejects protocol-
        // relative (`//`) AND backslash variants (`/\`) — browsers normalise
        // `\` to `/` in URLs, so `/\evil.com` would become `//evil.com`.
        if (!/^\/(?![\/\\])/.test(href)) return '';
        return href;
    }

    // A navigation href in the page's language. The server prints the page's
    // locale prefix ('/uk', or '' for the default locale or when prefixing is
    // off); a root-relative link from the contract or a row action that does
    // not carry it yet gets it, so a Ukrainian CRM does not drop to English on
    // the first row click. Action routes are not navigations and stay as written.
    function inPageLocale(href, prefix) {
        if (href === '' || prefix === '') return href;
        if (href === prefix || href.indexOf(prefix + '/') === 0 || href.indexOf(prefix + '?') === 0 || href.indexOf(prefix + '#') === 0) return href;
        return prefix + href;
    }

    /** The page's own words (grid-v2.html.twig translates them), the English ones where it gives none. */
    function wordsOf(root) {
        return wordsIn(root, 'data-ui-grid-words');
    }

    // ------------------------------------------------------------------
    // Grid instance
    // ------------------------------------------------------------------
    function bootGrid(root) {
        if (root.__uiGridV2Booted) return;
        root.__uiGridV2Booted = true;

        var endpoint = root.getAttribute('data-ui-grid-endpoint') || '';
        if (endpoint === '') return;
        // Security: only same-origin, root-relative endpoints. The runtime echoes
        // the XSRF-TOKEN cookie back as X-CSRF-Token on every non-GET request, so
        // an absolute or protocol-relative endpoint would leak that token to a
        // cross-origin host. Refuse anything that is not a single-leading-slash path.
        // A backslash counts as a slash in a URL: `/\evil.test` is `//evil.test`.
        if (!/^\/(?![\/\\])/.test(endpoint)) {
            root.setAttribute('data-ui-grid-v2-state', 'error');
            return;
        }

        var gridId = root.getAttribute('data-ui-grid-v2') || 'grid';
        var word = wordsOf(root);
        var emptyMessage = root.getAttribute('data-ui-grid-empty') || word('empty', 'No rows.');

        // Page-local action overlay (same role as the no-JS fallback URL:
        // genuinely page-local until the contract serves `ui.actions`).
        var shellActions = [];
        var actionsRaw = root.getAttribute('data-ui-grid-actions');
        if (actionsRaw) {
            try {
                var parsed = JSON.parse(actionsRaw);
                if (Array.isArray(parsed)) shellActions = parsed;
            } catch (e) { /* malformed page-local overlay — ignore */ }
        }

        // Page-local row actions: [{label, href?} | {label, route, method?, confirm?}],
        // `{field}` placeholders filled from the row.
        var rowActions = [];
        var rowActionsRaw = root.getAttribute('data-ui-grid-row-actions');
        if (rowActionsRaw) {
            try {
                var parsedRow = JSON.parse(rowActionsRaw);
                if (Array.isArray(parsedRow)) {
                    rowActions = parsedRow.filter(function (a) {
                        return a && typeof a.label === 'string' && (typeof a.href === 'string' || typeof a.route === 'string');
                    });
                }
            } catch (e) { /* malformed page-local overlay — ignore */ }
        }

        // Server actions (row / bulk / header), run through HUG by the grid's
        // #[AsGridAction]; the list is also signed into the grid's event
        // context, so this copy only decides what to draw.
        var serverActions = [];
        var serverRaw = root.getAttribute('data-ui-grid-server-actions');
        if (serverRaw && root.getAttribute('data-ui-component-instance-id')) {
            try {
                var parsedServer = JSON.parse(serverRaw);
                if (Array.isArray(parsedServer)) {
                    serverActions = parsedServer.filter(function (a) {
                        return a && typeof a.id === 'string' && typeof a.label === 'string' && Array.isArray(a.scopes);
                    });
                }
            } catch (e) { /* malformed — no server actions */ }
        }

        root.setAttribute('data-ui-grid-v2-state', 'loading');

        loadContract(endpoint).then(function (contract) {
            var instance = createInstance(root, gridId, endpoint, contract, shellActions, emptyMessage, rowActions, serverActions);
            instance.start();
        }).catch(function (err) {
            root.setAttribute('data-ui-grid-v2-state', 'error');
            var error = el('p', {
                'data-ui-grid-error': '', 'ui-zone': 'top',
                'ui-text': 'muted',
                style: 'margin:0;border-left:4px solid var(--ui-state-danger);padding:0.75rem;',
                'aria-live': 'polite',
            }, word('unavailable', 'Grid unavailable') + ': ' + (err && err.message ? err.message : 'contract error'));
            root.appendChild(error);
        });
    }

    function createInstance(root, gridId, endpoint, contract, shellActions, emptyMessage, rowActions, serverActions) {
        var word = wordsOf(root);
        var locale = localeOf(root);
        // The page's locale prefix, printed by the server (see inPageLocale).
        var localePrefix = root.getAttribute('data-ui-grid-locale-prefix') || '';
        if (!/^(\/[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})?)?$/.test(localePrefix)) localePrefix = '';
        var collection = contract.collection || {};
        var paginationPolicy = collection.pagination || {};
        var sortFields = (collection.sort && Array.isArray(collection.sort.fields)) ? collection.sort.fields : [];
        var filterFields = (collection.filter && collection.filter.fields && typeof collection.filter.fields === 'object')
            ? collection.filter.fields : {};
        var search = collection.search || null;
        var ui = contract.ui || {};
        var uiActions = Array.isArray(ui.actions) ? ui.actions : [];
        var actions = uiActions.length > 0 ? uiActions : shellActions;
        var columns = deriveColumns(contract);
        serverActions = serverActions || [];
        var inScope = function (scope) {
            return serverActions.filter(function (a) { return a.scopes.indexOf(scope) >= 0; });
        };
        var serverRow = inScope('row');
        var serverBulk = inScope('bulk');
        var serverHeader = inScope('header');
        var gridIdField = (contract.output && typeof contract.output.idField === 'string') ? contract.output.idField
            : ((contract.ui && typeof contract.ui.idField === 'string') ? contract.ui.idField : null);
        // Row selection exists only for a bulk action, over rows that have an id.
        var selectable = serverBulk.length > 0 && gridIdField !== null;
        var pins = pinsOf(columns, gridIdField, selectable, rowActions.length > 0 || serverRow.length > 0);
        var selected = {};          // id → true, only ids on the current page
        var pendingAction = null;   // {scope, timer} while an action runs
        var pageWindow = (ui.client && typeof ui.client.pageWindowSize === 'number')
            ? Math.max(1, Math.min(25, ui.client.pageWindowSize)) : DEFAULT_PAGE_WINDOW;

        var defaultSort = (collection.sort && typeof collection.sort.default === 'string')
            ? collection.sort.default : '';

        var state = {
            q: '',
            sort: defaultSort,
            filters: {},          // field → {op, value}
            perPage: typeof paginationPolicy.defaultPerPage === 'number' ? paginationPolicy.defaultPerPage : null,
            mode: null,           // authoritative ONLY from meta.pagination.mode
            page: 1,
            cursor: '',
            cursorTrail: [''],
            cursorIndex: 0,
            nextCursor: '',
            restorePage: null,    // ?<ns>-page from the URL, applied once the mode is known
            pulling: false,
            pullAgain: false,     // a refresh landed while a pull was in flight
            fromFirstRow: false,  // another view was asked for and its rows are not here yet
            recovered: false,     // one-shot guard for invalid_pagination auto-recovery
            // --- One Way Phase 4: SSE transport state -------------------
            transport: null,      // 'sse' | 'pull' — decided in start(); sse→pull without a KISS session
            subscriptionId: null, // this grid's subscription on the page's KISS stream
        };
        var channel = null;         // openFeedChannel handle
        var sseAdvertised = Array.isArray(contract.modes) && contract.modes.indexOf('sse') >= 0
            && typeof contract.name === 'string' && contract.name !== '';
        // A field offering both gte and lte is a range ("from" / "to");
        // every other filter is one control with its default operator.
        state.ranges = {};
        var isRange = function (operators) {
            return Array.isArray(operators) && operators.indexOf('gte') >= 0 && operators.indexOf('lte') >= 0;
        };
        Object.keys(filterFields).forEach(function (field) {
            if (isRange(filterFields[field])) state.ranges[field] = { gte: '', lte: '' };
            else state.filters[field] = { op: defaultOperatorFor(filterFields[field]), value: '' };
        });

        /** Every filter term of the current view, as the wire syntax wants them. */
        function filterTerms() {
            var terms = [];
            Object.keys(state.filters).forEach(function (field) {
                var f = state.filters[field];
                if (f.value !== '') terms.push(field + ':' + f.op + ':' + f.value);
            });
            Object.keys(state.ranges).forEach(function (field) {
                ['gte', 'lte'].forEach(function (op) {
                    if (state.ranges[field][op] !== '') terms.push(field + ':' + op + ':' + state.ranges[field][op]);
                });
            });
            return terms;
        }

        // ---- URL state (opt-in: data-ui-grid-url="<namespace>") ----------
        // The view lives in the address bar as `<ns>-q`, `<ns>-sort`,
        // `<ns>-filter`, `<ns>-perPage`, `<ns>-page`: restored on load — a
        // link is attacker input, so each value must fit THIS grid's contract
        // (the feed validates again) — and rewritten after every render.
        var urlNs = root.getAttribute('data-ui-grid-url') || '';
        if (!/^[A-Za-z][A-Za-z0-9_]{0,23}$/.test(urlNs)) urlNs = '';
        restoreFromUrl();

        // ---- skeleton -------------------------------------------------
        var refs = buildSkeleton();
        // Where the grid fills an area (css/zones.css) the rows scroll, so the keyboard has to reach
        // them. That may begin or end while the page is open: a grid beside it is hidden or shown.
        var filling = new ResizeObserver(function () {
            var fills = getComputedStyle(root).containerType === 'inline-size';
            [['tabindex', '0'], ['role', 'region'], ['aria-label', word('rows', 'Rows')]].forEach(function (says) {
                if (fills) refs.scroll.setAttribute(says[0], says[1]); else refs.scroll.removeAttribute(says[0]);
            });
        });
        filling.observe(root);
        if (refs.search) refs.search.value = state.q;
        Object.keys(refs.filterInputs || {}).forEach(function (field) {
            refs.filterInputs[field].value = state.filters[field].value;
        });
        Object.keys(refs.rangeInputs || {}).forEach(function (field) {
            refs.rangeInputs[field].gte.value = state.ranges[field].gte;
            refs.rangeInputs[field].lte.value = state.ranges[field].lte;
        });
        showWhatIsOn();

        function buildSkeleton() {
            var r = {};

            r.error = el('p', {
                'data-ui-grid-error': '', 'ui-zone': 'top',
                hidden: '',
                'ui-text': 'muted',
                'sx-surface': 'panel', 'sx-padding': '3', 'sx-radius': 'md',
                style: 'margin:0;border-left:4px solid var(--ui-state-danger);',
                'aria-live': 'polite',
            });
            root.appendChild(r.error);

            // Controls: search + filters + page size, all derived from the
            // contract; the form exists only when something is declared.
            var hasControls = search !== null
                || Object.keys(state.filters).length > 0
                || Object.keys(state.ranges).length > 0;
            if (hasControls) {
                r.form = el('form', {
                    'data-ui-grid-form': '', 'ui-zone': 'top',
                    method: 'get',
                    'sx-surface': 'panel', 'sx-padding': '3', 'sx-radius': 'md',
                    'sx-layout': 'cluster', 'sx-gap': '2', 'sx-align': 'end',
                    style: 'flex-wrap:wrap;',
                });

                if (search !== null) {
                    var searchLabel = el('label', { 'sx-layout': 'stack', 'sx-gap': '1', style: 'min-width:18rem;flex:1 1 18rem;' });
                    searchLabel.appendChild(el('span', { 'ui-text': 'label', style: 'font-size:0.8125rem;font-weight:500;' }, word('search', 'Search')));
                    var searchOverlay = (ui.filters && ui.filters.q) || {};
                    r.search = el('input', {
                        type: 'search',
                        name: search.param || 'q',
                        'data-ui-grid-search': '',
                        maxlength: '100',
                        placeholder: typeof searchOverlay.placeholder === 'string' ? searchOverlay.placeholder : '',
                        style: INPUT_STYLE,
                    });
                    searchLabel.appendChild(r.search);
                    r.form.appendChild(searchLabel);
                }
                // Shown where the grid fills an area as narrow as a phone (css/grid.css): the
                // filters that do not fit beside the search wait behind it.
                if (Object.keys(state.filters).length > 0 || Object.keys(state.ranges).length > 0) {
                    r.filtersToggle = el('button', { type: 'button', 'data-ui-grid-filters-toggle': '', 'aria-expanded': 'false', style: BUTTON_STYLE + CONTROL_HEIGHT });
                    r.filtersToggle.addEventListener('click', function () { openFilters(r, !r.form.hasAttribute('data-ui-grid-filters-open')); });
                    r.form.appendChild(r.filtersToggle);
                }

                r.filterInputs = {};
                Object.keys(state.filters).forEach(function (field) {
                    var overlay = (ui.filters && ui.filters[field]) || {};
                    var fLabel = el('label', { 'sx-layout': 'stack', 'sx-gap': '1', style: 'min-width:10rem;' });
                    fLabel.appendChild(el('span', { 'ui-text': 'label', style: 'font-size:0.8125rem;font-weight:500;' },
                        typeof overlay.label === 'string' ? overlay.label : humanizeFieldName(field)));
                    var input = el('input', {
                        type: 'text',
                        name: field,
                        'data-ui-grid-filter': field,
                        maxlength: '100',
                        placeholder: typeof overlay.placeholder === 'string' ? overlay.placeholder : '',
                        style: INPUT_STYLE,
                    });
                    fLabel.appendChild(input);
                    r.form.appendChild(fLabel);
                    r.filterInputs[field] = input;
                });

                r.rangeInputs = {};
                Object.keys(state.ranges).forEach(function (field) {
                    var overlay = (ui.filters && ui.filters[field]) || {};
                    var label = typeof overlay.label === 'string' ? overlay.label : humanizeFieldName(field);
                    var kind = overlay.input === 'date' ? 'date' : (overlay.input === 'number' ? 'number' : 'text');
                    var group = el('fieldset', { 'data-ui-grid-filter-range': field, 'sx-layout': 'stack', 'sx-gap': '1', style: 'border:0;margin:0;padding:0;min-width:12rem;' });
                    // The gap of a stack passes a legend by: it stands above the fieldset's content.
                    group.appendChild(el('legend', { 'ui-text': 'label', style: 'font-size:0.8125rem;font-weight:500;padding:0;margin-bottom:var(--ui-space-1);' }, label));
                    var row = el('div', { 'sx-layout': 'cluster', 'sx-gap': '1', style: 'flex-wrap:nowrap;' });
                    var pair = {};
                    [['gte', 'from'], ['lte', 'to']].forEach(function (end) {
                        var input = el('input', {
                            type: kind,
                            'data-ui-grid-range': end[0],
                            'aria-label': label + ' ' + end[1],
                            placeholder: end[1],
                            style: INPUT_STYLE + 'width:8.5rem;',
                        });
                        if (kind === 'number') input.setAttribute('step', 'any');
                        row.appendChild(input);
                        pair[end[0]] = input;
                    });
                    group.appendChild(row);
                    r.form.appendChild(group);
                    r.rangeInputs[field] = pair;
                });

                if (search !== null || Object.keys(state.filters).length > 0 || Object.keys(state.ranges).length > 0) {
                    r.form.appendChild(el('button', {
                        type: 'submit',
                        style: CONTROL_HEIGHT + 'padding:0 1rem;border:0;border-radius:var(--ui-radius-sm);background:var(--ui-accent-brand);color:var(--ui-text-on-accent);font-size:0.875rem;cursor:pointer;',
                    }, word('apply', 'Apply')));
                    var clear = el('button', { type: 'button', 'data-ui-grid-clear': '', 'ui-text': 'muted', style: CONTROL_HEIGHT + 'font-size:0.875rem;border:0;background:none;cursor:pointer;' }, word('clear', 'Clear'));
                    clear.addEventListener('click', function () {
                        if (r.search) r.search.value = '';
                        Object.keys(r.filterInputs || {}).forEach(function (f) { r.filterInputs[f].value = ''; });
                        Object.keys(r.rangeInputs || {}).forEach(function (f) { r.rangeInputs[f].gte.value = ''; r.rangeInputs[f].lte.value = ''; });
                        readControls();
                        resetView();
                        refresh();
                    });
                    r.clear = clear;
                    r.form.appendChild(clear);
                }

                r.form.addEventListener('submit', function (event) {
                    event.preventDefault();
                    readControls();
                    resetView();
                    refresh();
                    if (!r.form.hasAttribute('data-ui-grid-filters-open')) return;
                    openFilters(r, false);
                    // The control it was sent from went away with them, unless it was the search.
                    if (document.activeElement !== r.search) r.filtersToggle.focus();
                });
                root.appendChild(r.form);
            }

            if (actions.length > 0 || serverHeader.length > 0) {
                var toolbar = el('div', { 'data-ui-grid-toolbar': '', 'ui-zone': 'top', 'sx-layout': 'cluster', 'sx-gap': '3', 'sx-align': 'center', style: 'flex-wrap:wrap;' });
                serverHeader.forEach(function (action) {
                    var hbtn = serverButton(action, {});
                    hbtn.addEventListener('click', function () { runServerAction(action, 'header', [], null); });
                    toolbar.appendChild(hbtn);
                });
                actions.forEach(function (action) {
                    if (!action || typeof action.label !== 'string' || typeof action.route !== 'string') return;
                    var btn = el('button', {
                        type: 'button',
                        'data-ui-grid-action': '',
                        'data-ui-grid-action-route': action.route,
                        'data-ui-grid-action-method': typeof action.method === 'string' ? action.method : 'POST',
                        ui: 'button', 'data-ui-primitive': 'platform.button', 'ui-variant': 'solid', 'ui-tone': 'brand',
                        style: 'margin-left:auto;font-size:0.8125rem;',
                    }, action.label);
                    btn.addEventListener('click', function () { invokeAction(btn); });
                    toolbar.appendChild(btn);
                });
                root.appendChild(toolbar);
            }

            if (selectable) {
                r.bulkBar = el('div', {
                    'data-ui-grid-bulk': '', 'ui-zone': 'top', hidden: '', role: 'region', 'aria-label': word('selected_rows', 'Selected rows'),
                    'sx-surface': 'panel', 'sx-padding': '2', 'sx-radius': 'md', 'sx-layout': 'cluster', 'sx-gap': '2', 'sx-align': 'center',
                    style: 'flex-wrap:wrap;border-left:4px solid var(--ui-accent-brand);',
                });
                r.bulkCount = el('span', { 'data-ui-grid-bulk-count': '', 'ui-text': 'label', 'aria-live': 'polite' });
                r.bulkBar.appendChild(r.bulkCount);
                serverBulk.forEach(function (action) {
                    var bbtn = serverButton(action, {});
                    bbtn.addEventListener('click', function () { runServerAction(action, 'bulk', selectedIds(), null); });
                    r.bulkBar.appendChild(bbtn);
                });
                var clearSel = el('button', { type: 'button', 'data-ui-grid-bulk-clear': '', style: BUTTON_STYLE + 'margin-left:auto;' }, word('clear_selection', 'Clear selection'));
                clearSel.addEventListener('click', function () { selected = {}; syncSelection(); });
                r.bulkBar.appendChild(clearSel);
                root.appendChild(r.bulkBar);
            }

            r.empty = el('section', {
                'data-ui-grid-empty': '', 'ui-zone': 'middle',
                hidden: '',
                'sx-surface': 'panel', 'sx-padding': '5', 'sx-radius': 'md', 'sx-layout': 'stack', 'sx-gap': '2',
            });
            r.empty.appendChild(el('strong', { 'ui-text': 'label' }, emptyMessage));
            root.appendChild(r.empty);

            r.tableWrap = el('section', { 'data-ui-grid-table-wrap': '', 'ui-zone': 'middle', hidden: '', 'sx-layout': 'stack', 'sx-gap': '2' });
            r.paginationText = el('p', { 'data-ui-grid-pagination-text': '', 'ui-text': 'muted', style: 'margin:0;font-size:0.8125rem;' });

            var panel = el('div', { 'data-ui-grid-scroll': '', 'sx-surface': 'panel', 'sx-radius': 'md', style: 'overflow:auto;' });
            if (pins.select || pins.actions || pins.columns.some(Boolean)) panel.setAttribute('ui-pins', pins.select ? 'select' : '');
            r.scroll = panel;
            var table = el('table', { style: 'width:100%;border-collapse:collapse;' });
            var thead = el('thead', null);
            var headRow = el('tr', { style: 'background:var(--ui-surface-sunken);' });
            if (selectable) {
                var selTh = el('th', { style: TH_STYLE + 'width:2.5rem;' });
                r.selectAll = el('input', { type: 'checkbox', 'data-ui-grid-select-all': '', 'aria-label': word('select_all', 'Select every row on this page') });
                r.selectAll.addEventListener('change', function () {
                    var on = r.selectAll.checked;
                    selected = {};
                    if (on) currentIds().forEach(function (id) { selected[id] = true; });
                    syncSelection();
                });
                contentOf(selTh, pins.select).appendChild(r.selectAll);
                headRow.appendChild(selTh);
            }
            r.sortHeaders = {};
            columns.forEach(function (col, i) {
                var sortable = sortFields.indexOf(col.field) >= 0;
                var th = el('th', { 'ui-text': 'label', style: TH_STYLE });
                var holds = contentOf(th, pins.columns[i]);
                if (sortable) {
                    var link = el('a', {
                        'data-ui-grid-sort': '',
                        'data-ui-grid-sort-field': col.field,
                        href: '#',
                        style: 'color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:0.25rem;',
                    });
                    link.appendChild(el('span', null, col.label));
                    var indicator = el('span', { 'data-ui-grid-sort-indicator': '', 'aria-hidden': 'true', style: 'font-size:0.6875rem;opacity:0.7;' }, '↕');
                    link.appendChild(indicator);
                    link.addEventListener('click', function (event) {
                        event.preventDefault();
                        toggleSort(col.field);
                    });
                    th.setAttribute('aria-sort', 'none');
                    holds.appendChild(link);
                    r.sortHeaders[col.field] = { th: th, indicator: indicator };
                } else {
                    holds.textContent = col.label;
                }
                headRow.appendChild(th);
            });
            if (rowActions.length > 0 || serverRow.length > 0) {
                var actionsTh = el('th', { 'ui-text': 'label', style: TH_STYLE });
                contentOf(actionsTh, pins.actions).textContent = word('actions', 'Actions');
                headRow.appendChild(actionsTh);
            }
            thead.appendChild(headRow);
            table.appendChild(thead);
            r.tbody = el('tbody', { 'data-ui-grid-tbody': '' });
            table.appendChild(r.tbody);
            panel.appendChild(table);
            r.tableWrap.appendChild(panel);

            r.pagination = el('nav', {
                'data-ui-grid-pagination': '',
                'aria-label': word('pages', 'Grid pagination'),
                'sx-layout': 'cluster', 'sx-gap': '2', 'sx-align': 'center',
                style: 'margin:0;flex-wrap:wrap;font-size:0.875rem;',
            });
            // Under the rows: what is shown, the pages, and how many rows a page has.
            var foot = el('div', { 'data-ui-grid-foot': '', 'ui-zone': 'bottom', 'sx-layout': 'cluster', 'sx-gap': '3', 'sx-align': 'center', style: 'flex-wrap:wrap;' });
            foot.appendChild(r.paginationText);
            foot.appendChild(r.pagination);
            if (Array.isArray(paginationPolicy.perPageOptions) && paginationPolicy.perPageOptions.length > 0) {
                var sizeLabel = el('label', { 'sx-layout': 'cluster', 'sx-gap': '2', 'sx-align': 'center', 'ui-text': 'muted', style: 'margin-left:auto;font-size:0.8125rem;' });
                sizeLabel.appendChild(el('span', null, word('page_size', 'Rows per page')));
                r.perPage = el('select', { name: 'perPage', 'data-ui-grid-per-page': '', style: INPUT_STYLE });
                paginationPolicy.perPageOptions.forEach(function (opt) {
                    var option = el('option', { value: String(opt) }, String(opt));
                    if (opt === state.perPage) option.setAttribute('selected', '');
                    r.perPage.appendChild(option);
                });
                sizeLabel.appendChild(r.perPage);
                foot.appendChild(sizeLabel);
                r.perPage.addEventListener('change', function () {
                    state.perPage = parseInt(r.perPage.value, 10) || state.perPage;
                    resetView();
                    refresh();
                });
            }
            root.appendChild(r.tableWrap);
            // Beside the table, not in it: with no rows, or after an error, a page size can still be chosen.
            root.appendChild(foot);

            return r;
        }

        function restoreFromUrl() {
            if (urlNs === '') return;
            var params = new URLSearchParams(window.location.search);
            var read = function (name) { return params.get(urlNs + '-' + name); };
            var q = read('q');
            // Without a search field nobody could see it or take it back.
            if (search !== null && q !== null && q.length <= 100) state.q = q.trim();
            var sort = read('sort');
            if (sort !== null && sortFields.indexOf(sort.replace(/^-/, '')) >= 0) state.sort = sort;
            var filter = read('filter');
            if (filter !== null && filter.length <= 1000) {
                filter.split(';').forEach(function (term) {
                    var m = /^([A-Za-z_][A-Za-z0-9_]*):([a-z]+):(.{1,100})$/.exec(term);
                    // A filter control sends its own operator: a restored term
                    // with any other (unknown, or valid but not the control's)
                    // would stick to every value typed after it.
                    if (m && state.filters[m[1]]) {
                        if (m[2] === state.filters[m[1]].op) state.filters[m[1]].value = m[3];
                    }
                    else if (m && state.ranges[m[1]] && (m[2] === 'gte' || m[2] === 'lte')) state.ranges[m[1]][m[2]] = m[3];
                });
            }
            var perPage = parseInt(read('perPage') || '', 10);
            var options = paginationPolicy.perPageOptions;
            if (perPage > 0 && (!Array.isArray(options) || options.indexOf(perPage) >= 0)) state.perPage = perPage;
            var page = read('page');
            // The pagination mode is known only from the first answer: the page
            // is asked for once the feed says it pages by number.
            if (page !== null && /^[1-9]\d{0,5}$/.test(page)) state.restorePage = parseInt(page, 10);
        }

        function writeToUrl() {
            if (urlNs === '') return;
            var url = new URL(window.location.href);
            var set = function (name, value) {
                if (value === null || value === '') url.searchParams.delete(urlNs + '-' + name);
                else url.searchParams.set(urlNs + '-' + name, value);
            };
            var terms = filterTerms();
            set('q', state.q);
            set('sort', state.sort === defaultSort ? null : state.sort);
            set('filter', terms.join(';'));
            set('perPage', state.perPage === paginationPolicy.defaultPerPage || state.perPage === null ? null : String(state.perPage));
            set('page', state.mode === 'page' && state.page > 1 ? String(state.page) : null);
            var target = url.pathname + url.search + url.hash;
            if (target === window.location.pathname + window.location.search + window.location.hash) return;
            var nav = window.SemitexaNavigation;
            if (nav && typeof nav.recordUrl === 'function' && nav.isShellPage()) nav.recordUrl(target, { replace: true });
            else window.history.replaceState(window.history.state, '', target);
        }

        // ---- state helpers --------------------------------------------
        function openFilters(r, open) {
            r.form.toggleAttribute('data-ui-grid-filters-open', open);
            r.filtersToggle.setAttribute('aria-expanded', String(open));
        }

        function showWhatIsOn() {
            if (refs.clear) refs.clear.hidden = filterTerms().length === 0 && state.q === '';
            if (!refs.filtersToggle) return;
            var on = Object.keys(state.filters).filter(function (field) { return state.filters[field].value !== ''; }).length
                + Object.keys(state.ranges).filter(function (field) { return state.ranges[field].gte !== '' || state.ranges[field].lte !== ''; }).length;
            refs.filtersToggle.textContent = on === 0 ? word('filters', 'Filters') : word('filters_on', 'Filters: {count}', { count: on });
        }

        function readControls() {
            if (refs.search) state.q = refs.search.value.trim();
            Object.keys(refs.filterInputs || {}).forEach(function (field) {
                state.filters[field].value = refs.filterInputs[field].value.trim();
            });
            Object.keys(refs.rangeInputs || {}).forEach(function (field) {
                state.ranges[field].gte = refs.rangeInputs[field].gte.value.trim();
                state.ranges[field].lte = refs.rangeInputs[field].lte.value.trim();
            });
            showWhatIsOn();
        }

        // Any view change (sort / filter / q / perPage) invalidates the
        // cursor fingerprint and the page position — reset both, and read
        // the new view from its first row.
        function resetView() {
            state.page = 1;
            state.cursor = '';
            state.cursorTrail = [''];
            state.cursorIndex = 0;
            state.nextCursor = '';
            fromFirstRow();
        }

        // Another view is read from its first row: at once, and once more when its rows are here,
        // for whoever scrolled the ones before them meanwhile.
        function fromFirstRow() {
            refs.scroll.scrollTop = 0;
            state.fromFirstRow = true;
        }

        function toggleSort(field) {
            // First click sorts descending (date-like default, matching the
            // legacy grids), second click flips ascending.
            state.sort = (state.sort === '-' + field) ? field : '-' + field;
            resetView();
            refresh();
        }

        function buildQuery() {
            var params = new URLSearchParams();
            if (state.q !== '') {
                // Use the SERVER-declared search parameter name from the contract
                // (collection.search.param), falling back to 'q'. A grid whose
                // route advertises a custom search key was otherwise sending the
                // wrong query parameter, so search silently did nothing.
                var searchParam = (search && typeof search.param === 'string' && search.param !== '') ? search.param : 'q';
                params.set(searchParam, state.q);
            }
            if (state.sort !== '') params.set('sort', state.sort);
            var terms = filterTerms();
            if (terms.length > 0) params.set('filter', terms.join(';'));
            if (state.perPage !== null) params.set('perPage', String(state.perPage));
            // Pagination params follow the SERVER-declared mode only: an
            // explicit ?page= on a collection the server windowed by cursor
            // is a typed 400, so a fresh view sends neither and adopts the
            // mode from the response.
            if (state.mode === 'page' && state.page > 1) params.set('page', String(state.page));
            if (state.mode === 'cursor' && state.cursor !== '') params.set('cursor', state.cursor);
            return params;
        }

        // ---- data flow -------------------------------------------------
        function pull() {
            if (state.pulling) {
                // A view change landed mid-flight — re-pull when this request
                // settles so the rendered grid matches the FINAL view, never
                // the one that happened to be loading.
                state.pullAgain = true;
                return;
            }
            state.pulling = true;
            var generation = state.pullGeneration;
            var overtaken = function () {
                if (generation === state.pullGeneration) return false;
                state.pulling = false;
                // Paused again meanwhile: the pull it asked for is still wanted.
                if (state.transport === 'sse') state.pullAgain = false;
                else drainQueuedPull();
                return true;
            };
            root.setAttribute('data-ui-grid-v2-state', 'loading');
            var qs = buildQuery().toString();
            var url = qs === '' ? endpoint : endpoint + '?' + qs;
            // No explicit Accept header: the route's content negotiation maps
            // `Accept: application/json` to the page-JSON projection; the
            // default `*/*` yields the canonical `{data, meta}` envelope.
            // Say JSON: a feed route may also serve its page as text/html (one
            // route per screen), and `*/*` would then get the page.
            fetch(url, { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } })
                .then(function (res) {
                    return res.json().then(function (body) { return { ok: res.ok, body: body }; });
                })
                .then(function (result) {
                    if (overtaken()) return;
                    state.pulling = false;
                    if (drainQueuedPull()) return;
                    if (!result.ok || !result.body || !Array.isArray(result.body.data)) {
                        handleErrorEnvelope(result.body);
                        return;
                    }
                    state.recovered = false;
                    render(result.body);
                })
                .catch(function () {
                    if (overtaken()) return;
                    state.pulling = false;
                    if (drainQueuedPull()) return;
                    showError(word('unreachable', 'The grid feed is unreachable.'));
                });
        }

        // Settle path for a refresh that arrived during an in-flight pull:
        // the stale response is discarded and the FINAL view is fetched.
        function drainQueuedPull() {
            if (!state.pullAgain) return false;
            state.pullAgain = false;
            pull();
            return true;
        }

        // ---- One Way Phase 4: SSE transport -----------------------------
        // start() decides the transport ONCE from the contract: the page's KISS
        // stream when the route advertises SSE, plain pull otherwise. The
        // subscription itself lives in openFeedChannel (platform-ui/core).
        function start() {
            if (!sseAdvertised) {
                state.transport = 'pull';
                pull();
                return;
            }
            state.transport = 'sse';
            channel = openFeedChannel({
                feed: contract.name,
                params: currentViewParams,
                dataEvent: 'ui.collection.data',
                errorEvent: 'ui.collection.error',
                patchEvent: 'ui.collection.patch',
                onData: onDataEnvelope,
                onPatch: onPatchFrame,
                onError: function (envelope) {
                    if (!envelope) { showError(word('stream_failed', 'The grid stream reported an error.')); return; }
                    handleErrorEnvelope(envelope);
                },
                onStreamId: function (id) { state.subscriptionId = id; },
                onStatus: function (status) {
                    if (status === 'live' && channel) {
                        state.transport = 'sse';
                        // What a pull still on its way answers is older than the stream.
                        state.pullGeneration = (state.pullGeneration || 0) + 1;
                    }
                },
                onPull: function (paused) {
                    // No KISS session on this page: the feed's plain JSON GET.
                    // Paused, the channel stays: a later page resumes it.
                    state.transport = 'pull';
                    if (!paused) {
                        state.subscriptionId = null;
                        channel = null;
                    }
                    pull();
                }
            });
        }

        // A data frame — the body is the same canonical `{data, meta}`
        // envelope a pull body carries, so it routes through the SAME
        // render/error paths.
        function onDataEnvelope(envelope) {
            if (!envelope || !Array.isArray(envelope.data)) { handleErrorEnvelope(envelope); return; }
            state.recovered = false;
            refs.error.setAttribute('hidden', '');
            state.envelope = { data: envelope.data, meta: envelope.meta || {} };
            render(envelope);
        }

        // A keyed patch — what a live re-run changed in the page this grid was
        // last sent: rows upserted and removed by key, the new order, the meta
        // when it changed. Applied to that page; a patch that does not fit it
        // (a row it orders is not there) means the two drifted, and the grid
        // asks for its view again.
        function onPatchFrame(frame) {
            var patch = frame && frame.patch;
            var base = state.envelope;
            if (!patch || !base || typeof patch.key !== 'string' || !Array.isArray(patch.order)) { refresh(); return; }
            var byKey = {};
            base.data.forEach(function (row) { if (row && row[patch.key] != null) byKey[String(row[patch.key])] = row; });
            (patch.remove || []).forEach(function (id) { delete byKey[String(id)]; });
            (patch.upsert || []).forEach(function (row) { if (row && row[patch.key] != null) byKey[String(row[patch.key])] = row; });
            var rows = [];
            for (var i = 0; i < patch.order.length; i++) {
                var row = byKey[String(patch.order[i])];
                if (!row) { refresh(); return; }
                rows.push(row);
            }
            // It changes the page there was. Another one asked for meanwhile comes whole, and is
            // still to be read from its first row.
            var asked = state.fromFirstRow;
            state.fromFirstRow = false;
            onDataEnvelope({ data: rows, meta: frame.meta || base.meta });
            state.fromFirstRow = asked;
        }

        // The current view as a plain params object (q/sort/filter/perPage/page/
        // cursor) — the same coordinates buildQuery emits.
        function currentViewParams() {
            var p = {};
            buildQuery().forEach(function (value, key) { p[key] = value; });
            return p;
        }

        function isLive() {
            return state.transport === 'sse' && state.subscriptionId !== null && channel !== null;
        }

        // Every view change funnels here: the complete new view through HUG on
        // a live subscription (fresh rows arrive on KISS), a re-fetch otherwise.
        function refresh() {
            if (isLive()) {
                root.setAttribute('data-ui-grid-v2-state', 'loading');
                channel.view(currentViewParams());
                return;
            }
            // A paused feed comes back with the view it is told here.
            if (channel) channel.view(currentViewParams());
            pull();
        }

        function handleErrorEnvelope(body) {
            var code = body && typeof body.error === 'string' ? body.error : '';
            // Auto-recover once from a pagination-state mismatch (e.g. the
            // collection crossed the auto-mode countThreshold underneath a
            // stored page/cursor): reset to the first view and re-pull.
            if (code === 'invalid_pagination' && !state.recovered) {
                state.recovered = true;
                state.mode = null;
                resetView();
                refresh();
                return;
            }
            showError(body && typeof body.message === 'string' ? body.message : word('failed', 'The grid feed returned an error.'));
        }

        function showError(message) {
            root.setAttribute('data-ui-grid-v2-state', 'error');
            refs.error.textContent = message;
            refs.error.removeAttribute('hidden');
        }

        function invokeAction(btn) {
            sendAction(btn, btn.getAttribute('data-ui-grid-action-route') || '', btn.getAttribute('data-ui-grid-action-method') || 'POST');
        }

        function rowActionsCell(row) {
            var td = el('td', { style: TD_STYLE + 'white-space:nowrap;' });
            var holds = contentOf(td, pins.actions);
            rowActions.forEach(function (action, index) {
                if (index > 0) holds.appendChild(document.createTextNode(' '));
                if (typeof action.href === 'string') {
                    var href = inPageLocale(interpolateHref(action.href, row), localePrefix);
                    if (href !== '') holds.appendChild(el('a', { 'data-ui-grid-row-action': action.label, href: href, style: LINK_CELL_STYLE }, action.label));
                    return;
                }
                var route = interpolateHref(action.route, row);
                if (route === '') return;
                var btn = el('button', { type: 'button', 'data-ui-grid-row-action': action.label, style: BUTTON_STYLE }, action.label);
                btn.addEventListener('click', function () {
                    var question = typeof action.confirm === 'string' ? fillText(action.confirm, row) : null;
                    (question === null ? Promise.resolve(true) : confirmAction(question, action.label)).then(function (ok) {
                        if (ok) sendAction(btn, route, typeof action.method === 'string' ? action.method : 'POST');
                    });
                });
                holds.appendChild(btn);
            });
            var rowServerId = gridIdField && row && row[gridIdField] != null ? String(row[gridIdField]) : '';
            if (rowServerId !== '') {
                serverRow.forEach(function (action) {
                    if (holds.firstChild) holds.appendChild(document.createTextNode(' '));
                    var sbtn = serverButton(action, { 'data-ui-grid-row-action': action.label });
                    sbtn.addEventListener('click', function () { runServerAction(action, 'row', [rowServerId], row); });
                    holds.appendChild(sbtn);
                });
            }
            return td;
        }

        // ---- server actions (HUG) -----------------------------------------
        function serverButton(action, attrs) {
            var danger = action.tone === 'danger';
            return el('button', Object.assign({
                type: 'button',
                'data-ui-grid-server-action': action.id,
                style: BUTTON_STYLE + (danger ? 'color:var(--ui-state-danger);border-color:currentColor;' : ''),
            }, attrs), action.label);
        }

        function currentIds() {
            var ids = [];
            refs.tbody.querySelectorAll('[data-ui-grid-select]').forEach(function (box) {
                ids.push(box.getAttribute('data-ui-grid-select'));
            });
            return ids;
        }

        function selectedIds() {
            return Object.keys(selected);
        }

        function syncSelection() {
            if (!selectable) return;
            var count = selectedIds().length;
            var onPage = currentIds();
            refs.tbody.querySelectorAll('[data-ui-grid-select]').forEach(function (box) {
                box.checked = selected[box.getAttribute('data-ui-grid-select')] === true;
            });
            refs.selectAll.checked = onPage.length > 0 && count === onPage.length;
            refs.selectAll.indeterminate = count > 0 && count < onPage.length;
            refs.bulkCount.textContent = count === 1 ? '1 row selected' : count + ' rows selected';
            if (count > 0) refs.bulkBar.removeAttribute('hidden'); else refs.bulkBar.setAttribute('hidden', '');
        }

        function setBusy(busy) {
            if (busy) root.setAttribute('aria-busy', 'true'); else root.removeAttribute('aria-busy');
            root.querySelectorAll('[data-ui-grid-server-action]').forEach(function (b) { b.disabled = busy; });
        }

        function runServerAction(action, scope, ids, row) {
            if (pendingAction !== null) return;
            if (scope === 'bulk' && ids.length === 0) return;
            var text = scope === 'bulk' && typeof action.confirmBulk === 'string' ? action.confirmBulk : action.confirm;
            var question = null;
            if (typeof text === 'string' && text !== '') {
                text = text.replace(/\{count\}/g, String(ids.length));
                question = row ? fillText(text, row) : text;
            }
            (question === null ? Promise.resolve(true) : confirmAction(question, action.label)).then(function (ok) {
                if (!ok) return;
                var api = window.SemitexaUi;
                var instanceId = root.getAttribute('data-ui-component-instance-id') || '';
                setBusy(true);
                // Optimistic: an action that takes its rows away hides them now.
                var gone = [];
                if (action.optimistic === 'remove' && scope !== 'header') {
                    var wanted = {};
                    ids.forEach(function (id) { wanted[String(id)] = true; });
                    Array.prototype.forEach.call(refs.tbody.children, function (tr) {
                        if (wanted[tr.getAttribute('data-ui-grid-row-id')] === true && !tr.hidden) {
                            tr.hidden = true;
                            tr.setAttribute('data-ui-optimistic-gone', '');
                            gone.push(tr);
                        }
                    });
                }
                pendingAction = {
                    scope: scope,
                    gone: gone,
                    // A refused request (tampered, expired) answers no patch;
                    // do not leave the grid busy forever.
                    timer: setTimeout(function () {
                        restoreGone(pendingAction ? pendingAction.gone : []);
                        pendingAction = null;
                        setBusy(false);
                        showError(word('no_answer', 'The action did not answer. Reload the page and try again.'));
                    }, 30000),
                };
                var sent = api && typeof api.dispatch === 'function' && api.dispatch({
                    instanceId: instanceId, part: 'action', event: 'invoke',
                    value: { op: action.id, scope: scope, ids: ids },
                });
                if (!sent) {
                    clearTimeout(pendingAction.timer);
                    restoreGone(pendingAction.gone);
                    pendingAction = null;
                    setBusy(false);
                    showError(word('not_available', 'This action is not available on this page.'));
                }
            });
        }

        // The server answers with a toast and this event (UiResponsePatch::dispatch).
        root.addEventListener('ui-grid:action', function (event) {
            if (pendingAction === null) return;
            clearTimeout(pendingAction.timer);
            var scope = pendingAction.scope;
            var gone = pendingAction.gone || [];
            pendingAction = null;
            setBusy(false);
            var detail = event.detail || {};
            // Refused: the rows come back. Done: they stay hidden until the next
            // frame, which removes them — or shows any that are still there.
            if (!detail.ok) restoreGone(gone);
            if (detail.ok && scope === 'bulk') {
                selected = {};
                syncSelection();
            }
            // Live: the writes' invalidation re-runs the feed. Pull: re-pull once.
            if (detail.ok && !isLive()) pull();
        });

        function restoreGone(rows) {
            (rows || []).forEach(function (tr) {
                tr.hidden = false;
                tr.removeAttribute('data-ui-optimistic-gone');
            });
        }

        // Refused outright (an error answer, no network): no ui-grid:action
        // arrives, so the action ends here — the rows come back at once
        // instead of after the 30-second guard.
        var onActionFailed = function (event) {
            var captured = event.detail && event.detail.captured;
            if (pendingAction === null || !captured || captured.part !== 'action'
                || captured.instanceId !== (root.getAttribute('data-ui-component-instance-id') || '')) return;
            clearTimeout(pendingAction.timer);
            restoreGone(pendingAction.gone);
            pendingAction = null;
            setBusy(false);
            showError(word('not_done', 'The action did not go through. Nothing was changed.'));
        };
        document.addEventListener('semitexa:ui-event:failed', onActionFailed);

        /** `{field}` → the row's value, as text (the dialog sets textContent). */
        function fillText(template, row) {
            return template.replace(/\{([A-Za-z0-9_]+)\}/g, function (_m, field) {
                return row && row[field] != null ? String(row[field]) : '';
            });
        }

        // One native <dialog> per grid asks before a destructive row action:
        // showModal() gives the focus trap, Escape and the inert page.
        var confirmDialog = null;
        function confirmAction(question, label) {
            if (!confirmDialog) {
                confirmDialog = el('dialog', { 'data-ui-grid-confirm': '', style: 'padding:1.25rem;border:1px solid var(--ui-border-subtle);border-radius:var(--ui-radius-md);max-width:28rem;' });
                confirmDialog.appendChild(el('p', { 'data-ui-grid-confirm-text': '', style: 'margin:0 0 1rem;' }));
                var bar = el('div', { style: 'display:flex;gap:0.5rem;justify-content:flex-end;' });
                bar.appendChild(el('button', { type: 'button', value: 'cancel', 'data-ui-grid-confirm-cancel': '', style: BUTTON_STYLE }, word('cancel', 'Cancel')));
                bar.appendChild(el('button', { type: 'button', value: 'ok', 'data-ui-grid-confirm-ok': '', style: BUTTON_STYLE }));
                confirmDialog.appendChild(bar);
                root.appendChild(confirmDialog);
            }
            confirmDialog.querySelector('[data-ui-grid-confirm-text]').textContent = question;
            confirmDialog.querySelector('[data-ui-grid-confirm-ok]').textContent = label;
            return new Promise(function (resolve) {
                var answer = false;
                var onClick = function (event) {
                    var value = event.target && event.target.value;
                    if (value === 'ok' || value === 'cancel') {
                        answer = value === 'ok';
                        confirmDialog.close();
                    }
                };
                confirmDialog.addEventListener('click', onClick);
                confirmDialog.addEventListener('close', function () {
                    confirmDialog.removeEventListener('click', onClick);
                    resolve(answer);
                }, { once: true });
                confirmDialog.showModal();
            });
        }

        function sendAction(btn, route, methodName) {
            var method = String(methodName).toUpperCase();
            // Same-origin guard: action routes come from the contract (which
            // may be served from the sessionStorage cache) or the page-local
            // overlay — only a root-relative, non-protocol-relative route may
            // ever carry the CSRF token, and only over a mutating verb.
            if (!/^\/(?![\/\\])/.test(route)) return;
            if (method !== 'POST' && method !== 'PUT' && method !== 'PATCH' && method !== 'DELETE') return;
            btn.disabled = true;
            fetch(route, {
                method: method,
                credentials: 'same-origin',
                headers: withCsrf(method, {}),
            }).then(function (res) {
                btn.disabled = false;
                if (!res.ok) {
                    showError('Action failed (' + res.status + ').');
                    return;
                }
                // Live stream → the write's ui.invalidate publish re-runs the
                // feed and the fresh frame arrives on the open fd; nothing to
                // do here. Pull transport → one re-pull of the current view.
                if (!isLive()) pull();
            }).catch(function () {
                btn.disabled = false;
                showError('Action failed: network error.');
            });
        }

        // ---- rendering ---------------------------------------------------
        // A throw while drawing must end in the error state, not leave the
        // grid in 'loading' (or, on the pull path, be reported as an
        // unreachable feed). renderView() changes the DOM in steps, so a
        // throw half-way would leave new rows beside an old pager: the table
        // is emptied and hidden instead. The detail goes to the console, the
        // visitor gets a sentence.
        function render(envelope) {
            try {
                renderView(envelope);
            } catch (err) {
                console.error('[platform.grid] render failed', err);
                while (refs.tbody.firstChild) refs.tbody.removeChild(refs.tbody.firstChild);
                refs.tableWrap.setAttribute('hidden', '');
                refs.empty.setAttribute('hidden', '');
                refs.paginationText.setAttribute('hidden', '');
                refs.pagination.setAttribute('hidden', '');
                showError(word('not_drawn', 'The grid could not draw its rows.'));
            }
        }

        function renderView(envelope) {
            var rows = envelope.data;
            var meta = envelope.meta || {};
            var pagination = meta.pagination || {};

            // Mode is authoritative from the envelope — never inferred from
            // the presence of nextCursor.
            state.mode = typeof pagination.mode === 'string' ? pagination.mode : null;
            if (state.mode === 'page' && typeof pagination.page === 'number') state.page = pagination.page;
            state.nextCursor = (state.mode === 'cursor' && typeof pagination.nextCursor === 'string') ? pagination.nextCursor : '';

            refs.error.setAttribute('hidden', '');
            upgradeFilterControls(meta.filterOptions);
            renderRows(rows);
            renderSortIndicators();
            renderPaginationText(rows.length, pagination);
            renderPager(pagination);
            refs.paginationText.removeAttribute('hidden');
            refs.pagination.removeAttribute('hidden');

            if (rows.length === 0) {
                refs.scroll.scrollTop = 0; // hidden, it would come back where it was left
                refs.empty.removeAttribute('hidden');
                refs.tableWrap.setAttribute('hidden', '');
            } else {
                refs.empty.setAttribute('hidden', '');
                refs.tableWrap.removeAttribute('hidden');
                if (state.fromFirstRow) refs.scroll.scrollTop = 0;
            }
            state.fromFirstRow = false;
            root.setAttribute('data-ui-grid-v2-state', 'ready');

            if (state.restorePage && state.mode === 'page') {
                var restorePage = state.restorePage;
                state.restorePage = null;
                if (restorePage > 1 && restorePage !== state.page) {
                    state.page = restorePage;
                    refresh();
                    return;
                }
            }
            state.restorePage = null;
            writeToUrl();
        }

        // One Way Phase 5: server-fed select options. When the envelope's
        // `meta.filterOptions` carries an option list for a declared filter
        // field (`{ field: [{value, label}] }`), that field's control
        // upgrades from the default free-text input to a <select> — and the
        // list stays fresh on every frame (the server recomputes labels/
        // counts per request). The user's current value survives the
        // rebuild; a value the new list no longer offers falls back to ''
        // (no filter). Fields without options stay text inputs.
        function upgradeFilterControls(filterOptions) {
            if (!filterOptions || typeof filterOptions !== 'object') return;
            Object.keys(refs.filterInputs || {}).forEach(function (field) {
                var list = filterOptions[field];
                if (!Array.isArray(list) || list.length === 0) return;
                var control = refs.filterInputs[field];
                var current = control.value;
                if (control.tagName !== 'SELECT') {
                    var select = el('select', {
                        name: field,
                        'data-ui-grid-filter': field,
                        style: INPUT_STYLE,
                    });
                    // A choice is whole the moment it is made: no second click to apply it.
                    select.addEventListener('change', function () { readControls(); resetView(); refresh(); });
                    control.parentNode.replaceChild(select, control);
                    refs.filterInputs[field] = select;
                    control = select;
                } else {
                    while (control.firstChild) control.removeChild(control.firstChild);
                }
                var hasCurrent = false;
                list.forEach(function (opt) {
                    if (!opt || opt.value == null || opt.label == null) return;
                    var value = String(opt.value);
                    if (value === current) hasCurrent = true;
                    // semitexa/crud names the open choice "(any)" in every language.
                    control.appendChild(el('option', { value: value }, value === '' && opt.label === '(any)' ? word('any', 'Any') : String(opt.label)));
                });
                control.value = hasCurrent ? current : '';
            });
        }

        // Keyed: a row whose content did not change keeps its <tr> (focus, a
        // checked box, an open menu stay as they are); a changed or new one is
        // built afresh and, on a live update, marked `data-ui-row-updated` for a
        // moment; a row no longer on the page goes. A row without an id is
        // always built afresh.
        function renderRows(rows) {
            // A typed resource names its id in `output`; a field-driven feed (no
            // Resource DTO) names it in its `ui` block.
            var idField = (contract.output && typeof contract.output.idField === 'string') ? contract.output.idField
                : ((contract.ui && typeof contract.ui.idField === 'string') ? contract.ui.idField : null);
            var idOf = function (row) { return idField && row && row[idField] != null ? String(row[idField]) : null; };
            // A row that stays has the id and the content of one that is asked for.
            var keyOf = function (id, sig) { return id + '\n' + sig; };
            var asked = rows.map(function (row) { return keyOf(idOf(row), JSON.stringify(row)); });
            var wanted = new Set(asked);
            var before = new Map();
            var hadRows = refs.tbody.children.length > 0;
            Array.prototype.slice.call(refs.tbody.children).forEach(function (tr) {
                var id = tr.getAttribute('data-ui-grid-row-id');
                var key = keyOf(id, tr.__uiRowSig);
                if (id !== null && wanted.has(key) && !before.has(key)) before.set(key, tr);
            });
            // A view change (sort, page, filter) is a new page, not an update.
            var live = hadRows && root.getAttribute('data-ui-grid-v2-state') !== 'loading';
            // Other browsers keep in place what the visitor looks at. Safari does not, and forgets how far the
            // list, and the page it is in, were scrolled when most of the rows are other ones.
            var places = [];
            for (var box = live && !window.CSS.supports('overflow-anchor', 'auto') ? refs.scroll : null; box; box = box.parentElement) {
                if (box.scrollLeft !== 0 || box.scrollTop > 0) places.push({ box: box, left: box.scrollLeft, top: box.scrollTop });
            }
            var fresh = [];
            var drawn = rows.map(function (row, index) {
                var tr = idOf(row) !== null ? before.get(asked[index]) : undefined;
                if (tr) {
                    before.delete(asked[index]);
                    tr.removeAttribute('data-ui-row-updated');
                    // Still here after an optimistic removal: the server kept it.
                    if (tr.hasAttribute('data-ui-optimistic-gone')) {
                        tr.hidden = false;
                        tr.removeAttribute('data-ui-optimistic-gone');
                    }
                } else {
                    tr = buildRow(row, idField);
                    tr.__uiRowSig = JSON.stringify(row);
                    if (live) tr.setAttribute('data-ui-row-updated', '');
                    fresh.push(tr);
                }
                return tr;
            });
            // The rows that do not stay go first. Beside one of them every row under it would be moved,
            // and a row that is moved loses its focus and its open menu.
            var stay = new Set(drawn);
            Array.prototype.slice.call(refs.tbody.children).forEach(function (tr) { if (!stay.has(tr)) tr.remove(); });
            drawn.forEach(function (tr, index) {
                if (refs.tbody.children[index] !== tr) refs.tbody.insertBefore(tr, refs.tbody.children[index] || null);
            });
            places.forEach(function (was) {
                if (was.box.scrollLeft !== was.left || was.box.scrollTop !== was.top) was.box.scrollTo({ left: was.left, top: was.top, behavior: 'instant' });
            });
            // With all the rows in: an animation may lay the page out, and a list that is short for a moment
            // is scrolled up.
            if (live && fresh.length > 0) {
                // The colour itself: one by its name does not fade in Firefox, in `--pin-bar`.
                var brand = window.getComputedStyle(root).getPropertyValue('--ui-accent-brand').trim() || 'currentcolor';
                fresh.forEach(function (tr) { flash(tr, brand); });
            }
            if (selectable) {
                // Only rows on screen stay selected: a bulk action never
                // reaches a row the visitor can no longer see.
                var onPage = {};
                currentIds().forEach(function (id) { onPage[id] = true; });
                Object.keys(selected).forEach(function (id) { if (!onPage[id]) delete selected[id]; });
                syncSelection();
            }
        }

        // A brief accent bar at the start of a row a live update changed; none
        // for who asked for less motion. A bar, not a tint behind the text: a
        // tint lowered the row's text contrast below WCAG AA while it faded.
        // Web Animations, so no style element is needed under CSP.
        function flash(tr, brand) {
            var cell = tr.firstElementChild;
            if (!cell || typeof cell.animate !== 'function') return;
            if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
            // A pinned cell has the colour of its row in a layer above its own shadow, and draws
            // `--pin-bar` over that (css/pinned-columns.css).
            cell.animate([
                { boxShadow: 'inset 3px 0 0 ' + brand, '--pin-bar': brand },
                { boxShadow: 'inset 3px 0 0 transparent', '--pin-bar': 'transparent' }
            ], { duration: 1600, easing: 'ease-out' });
        }

        function buildRow(row, idField) {
                var tr = el('tr', { style: 'border-top:1px solid var(--ui-border-subtle);' });
                if (idField && row && row[idField] != null) {
                    tr.setAttribute('data-ui-grid-row-id', String(row[idField]));
                }
                if (selectable) {
                    var rowId = row && row[gridIdField] != null ? String(row[gridIdField]) : '';
                    var selTd = el('td', { style: TD_STYLE + 'width:2.5rem;' });
                    if (rowId !== '') {
                        var box = el('input', { type: 'checkbox', 'data-ui-grid-select': rowId, 'aria-label': word('select_row', 'Select row {id}', { id: rowId }) });
                        box.checked = selected[rowId] === true;
                        box.addEventListener('change', function () {
                            if (box.checked) selected[rowId] = true; else delete selected[rowId];
                            syncSelection();
                        });
                        contentOf(selTd, pins.select).appendChild(box);
                    } else if (pins.select) selTd.setAttribute('ui-pin', pins.select);
                    tr.appendChild(selTd);
                }
                columns.forEach(function (col, i) {
                    var td = el('td', { 'ui-text': 'body', style: TD_STYLE + (FORMAT_CELL_STYLES[col.format] || '') });
                    var holds = contentOf(td, pins.columns[i]);
                    var value = row && row[col.field] != null ? String(row[col.field]) : '';
                    if (col.format === 'badge') {
                        var variant = (col.variants && col.variants[value]) || 'neutral';
                        if (!BADGE_VARIANTS[variant]) variant = 'neutral';
                        var badgeText = col.labels && typeof col.labels[value] === 'string' ? col.labels[value] : value;
                        holds.appendChild(el('span', { 'data-ui-grid-badge': variant, 'data-ui-grid-value': value, style: BADGE_VARIANTS[variant] }, badgeText));
                    } else if (col.format === 'link' && col.href !== '') {
                        var href = inPageLocale(interpolateHref(col.href, row), localePrefix);
                        if (href !== '') {
                            holds.appendChild(el('a', { 'data-ui-grid-link': '', href: href, style: LINK_CELL_STYLE }, value));
                        } else {
                            holds.textContent = value;
                        }
                    } else if ((col.format === 'datetime' || col.format === 'date') && value !== '') {
                        holds.appendChild(timeCell(value, col.format, locale));
                    } else if (col.format === 'boolean') {
                        var yes = row[col.field] === true || value === '1' || value === 'true';
                        holds.appendChild(el('span', { 'data-ui-grid-boolean': yes ? 'yes' : 'no', 'aria-label': yes ? word('yes', 'Yes') : word('no', 'No'), title: yes ? word('yes', 'Yes') : word('no', 'No') }, yes ? '✓' : '–'));
                    } else if (col.format === 'url' && /^https?:\/\//i.test(value)) {
                        holds.appendChild(el('a', { 'data-ui-grid-link': '', href: value, rel: 'noopener noreferrer', target: '_blank', style: LINK_CELL_STYLE }, value));
                    } else {
                        holds.textContent = value;
                    }
                    tr.appendChild(td);
                });
                if (rowActions.length > 0 || serverRow.length > 0) tr.appendChild(rowActionsCell(row));
                return tr;
        }

        function renderSortIndicators() {
            Object.keys(refs.sortHeaders).forEach(function (field) {
                var header = refs.sortHeaders[field];
                if (state.sort === field) {
                    header.th.setAttribute('aria-sort', 'ascending');
                    header.indicator.textContent = '▲';
                } else if (state.sort === '-' + field) {
                    header.th.setAttribute('aria-sort', 'descending');
                    header.indicator.textContent = '▼';
                } else {
                    header.th.setAttribute('aria-sort', 'none');
                    header.indicator.textContent = '↕';
                }
            });
        }

        function renderPaginationText(rowCount, pagination) {
            var text = typeof pagination.total === 'number'
                ? word('shown_of', 'Showing {count} of {total}', { count: rowCount, total: pagination.total })
                : word('shown', 'Showing {count}', { count: rowCount });
            if (state.mode === 'page' && typeof pagination.pageCount === 'number' && pagination.pageCount > 1) {
                text += ' · ' + word('page_of', 'page {page} of {pages}', { page: state.page, pages: pagination.pageCount });
            }
            refs.paginationText.textContent = text;
        }

        function renderPager(pagination) {
            var nav = refs.pagination;
            while (nav.firstChild) nav.removeChild(nav.firstChild);
            nav.setAttribute('data-ui-grid-pagination-mode', state.mode || 'none');

            if (state.mode === 'page') {
                renderPagePager(nav, pagination);
            } else if (state.mode === 'cursor') {
                renderCursorPager(nav, pagination);
            }
            // mode null / 'single': no pager affordances at all.
        }

        // Page mode: numbered page buttons in a sliding window + prev/next
        // derived from hasPrevious/hasNext.
        function renderPagePager(nav, pagination) {
            var pageCount = typeof pagination.pageCount === 'number' ? pagination.pageCount : 1;
            if (pageCount <= 1) return;

            var prev = el('button', { type: 'button', 'data-ui-grid-prev': '', style: BUTTON_STYLE }, '← ' + word('previous', 'Previous'));
            if (!pagination.hasPrevious) prev.setAttribute('disabled', '');
            prev.addEventListener('click', function () { goToPage(state.page - 1); });
            nav.appendChild(prev);

            var half = Math.floor(pageWindow / 2);
            var start = Math.max(1, Math.min(state.page - half, pageCount - pageWindow + 1));
            var end = Math.min(pageCount, start + pageWindow - 1);
            var pages = el('span', { 'data-ui-grid-pages': '', style: 'display:inline-flex;flex-wrap:wrap;gap:0.25rem;' });
            for (var n = start; n <= end; n++) {
                (function (pageNumber) {
                    var btn = el('button', { type: 'button', 'data-ui-grid-page': String(pageNumber), style: BUTTON_STYLE }, String(pageNumber));
                    if (pageNumber === state.page) {
                        btn.setAttribute('aria-current', 'page');
                        btn.setAttribute('disabled', '');
                        btn.style.fontWeight = '700';
                    } else {
                        btn.addEventListener('click', function () { goToPage(pageNumber); });
                    }
                    pages.appendChild(btn);
                })(n);
            }
            nav.appendChild(pages);

            var next = el('button', { type: 'button', 'data-ui-grid-next': '', style: BUTTON_STYLE }, word('next', 'Next') + ' →');
            if (!pagination.hasNext) next.setAttribute('disabled', '');
            next.addEventListener('click', function () { goToPage(state.page + 1); });
            nav.appendChild(next);
        }

        // Cursor mode: NO page-number affordances — Previous comes from the
        // client-side cursor trail, Next from the server-minted nextCursor.
        function renderCursorPager(nav, pagination) {
            var prev = el('button', { type: 'button', 'data-ui-grid-prev': '', style: BUTTON_STYLE }, '← ' + word('previous', 'Previous'));
            if (state.cursorIndex === 0) prev.setAttribute('disabled', '');
            prev.addEventListener('click', function () {
                if (state.cursorIndex === 0) return;
                state.cursorIndex -= 1;
                state.cursor = state.cursorTrail[state.cursorIndex];
                fromFirstRow();
                refresh();
            });
            nav.appendChild(prev);

            nav.appendChild(el('span', { 'data-ui-grid-page-indicator': '', 'ui-text': 'muted', style: 'font-size:0.8125rem;' },
                word('view', 'View {page}', { page: state.cursorIndex + 1 })));

            var next = el('button', { type: 'button', 'data-ui-grid-next': '', style: BUTTON_STYLE }, word('next', 'Next') + ' →');
            if (!pagination.hasNext || state.nextCursor === '') next.setAttribute('disabled', '');
            next.addEventListener('click', function () {
                if (state.nextCursor === '') return;
                state.cursorIndex += 1;
                state.cursorTrail = state.cursorTrail.slice(0, state.cursorIndex);
                state.cursorTrail.push(state.nextCursor);
                state.cursor = state.nextCursor;
                fromFirstRow();
                refresh();
            });
            nav.appendChild(next);
        }

        function goToPage(pageNumber) {
            if (pageNumber < 1) return;
            state.page = pageNumber;
            fromFirstRow();
            refresh();
        }

        // Tear down: the channel hard-unsubscribes the shared subscription (so
        // the server reaps this grid's record) and/or closes the dedicated
        // stream + pending reconnect timer.
        function destroy() {
            document.removeEventListener('semitexa:ui-event:failed', onActionFailed);
            filling.disconnect();
            if (channel) {
                channel.close();
                channel = null;
            }
        }

        // Expose for diagnostics + E2E assertions.
        root.__uiGridV2 = { contract: contract, state: state, pull: pull, refresh: refresh, destroy: destroy };
        return { start: start, destroy: destroy };
    }

    // ------------------------------------------------------------------
    // Boot — the one element lifecycle (core.mount): every grid shell now
    // and later (deferred blocks, navigation swaps, morphs), and teardown —
    // a grid removed from the page unsubscribes so the server reaps its
    // subscription while the shared KISS stream survives.
    // ------------------------------------------------------------------
    var grids = mount('[data-ui-grid-v2]', {
        connect: function (root) {
            // What the server drew (the noscript fallback, the event manifest)
            // stays; what this instance adds (controls, table, confirm dialog,
            // an error) goes with it, or a root detached and re-added would
            // show the old, dead table beside the new one.
            var drawn = Array.prototype.slice.call(root.childNodes);
            bootGrid(root);
            return {
                destroy: function () {
                    if (root.__uiGridV2 && typeof root.__uiGridV2.destroy === 'function') {
                        try { root.__uiGridV2.destroy(); } catch (e) { /* noop */ }
                    }
                    Array.prototype.slice.call(root.childNodes).forEach(function (node) {
                        if (drawn.indexOf(node) < 0) root.removeChild(node);
                    });
                    root.__uiGridV2 = null;
                    root.__uiGridV2Booted = false;
                }
            };
        }
    });

    window.SemitexaUi.gridV2 = { bootAll: function (scope) { grids.scan(scope); } };
})();
