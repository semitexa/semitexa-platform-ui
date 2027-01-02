/**
 * pinned-columns.js — measures a table for css/pinned-columns.css, which keeps its pinned columns in
 * sight while the rest scrolls between them.
 *
 * It serves every box that says `ui-pins` and has a table right in it: platform.grid, platform.table, or
 * markup of a project's own. CSS does the pinning; here is only what it cannot know: whether the table is
 * wider than its box, how wide the columns came out, what colour is behind the rows, and whether
 * something is scrolled under a column. All of it is said on the box, in `ui-scrolls` and in custom
 * properties, and nothing on a cell: a row that a live update brings needs only the `ui-pin` of its
 * column.
 *
 * In a box as narrow as a phone only the first column stays, with the checkboxes before it
 * (`ui-pins="select"`), and so in one of which the pinned columns would leave too little.
 */
import { mount } from 'platform-ui/core';

/** In rem: a box narrower than this is as on a phone, with room for one column beside what scrolls. */
const NARROW = 30;
/** In rem: no pinned cell holds more than this on a screen of any width. */
const WIDEST = 20;
/** In rem: and every one of them at least this, in a box of any width. */
const LEAST = 4;
/** Of the box: what one pinned column may take, or the one that stays on a phone with its checkboxes, and all of them together. */
const ONE = 0.5;
const ALL = 0.6;
/** Of the box: with more than this taken, by what nothing breaks, only the first column stays. */
const MOST = 0.75;
/**
 * In pixels: as much as a scrollbar takes. Columns let go for want of room come back when there is that
 * much more of it: without them the rows are of another height, a scrollbar goes, and with it the reason.
 */
const SCROLLBAR = 20;

/** The boxes that scroll now, each with what paints it again: the colour behind the rows is not theirs to know of. */
const boxes = new Set();
let painting = 0;
const repaint = () => { if (boxes.size > 0) painting ||= requestAnimationFrame(() => { painting = 0; boxes.forEach((paint) => paint()); }); };
/** Told of the table, its box and every element that is in: a theme, a class or a style there may be another colour. */
const around = new MutationObserver(repaint);
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', repaint);
// A colour that changes slowly is read when it is there.
document.addEventListener('transitionend', (event) => { if (event.propertyName === 'background-color' && event.target.querySelector?.('[ui-scrolls]')) repaint(); });

/** How much a computed colour covers what is under it: 1 for an opaque one. */
function opacityOf(colour) {
    const alpha = /^rgba\([^)]*,\s*([\d.]+)\)$/.exec(colour) ?? /\/\s*([\d.]+)\)$/.exec(colour);
    return alpha ? Number(alpha[1]) : 1;
}

/** The colours behind the rows, from the table down to the first opaque one, as layers of a background. */
function surfaceOf(table) {
    const layers = [];
    for (let el = table; el; el = el.parentElement) {
        const colour = getComputedStyle(el).backgroundColor;
        const opacity = opacityOf(colour);
        if (opacity > 0) layers.push(colour);
        if (opacity === 1) return layers.map((layer) => `linear-gradient(${layer}, ${layer})`).join(', ');
    }
    return [...layers, 'Canvas'].map((layer) => `linear-gradient(${layer}, ${layer})`).join(', ');
}

/** What a measure found, before there was one. */
const UNKNOWN = { outer: 0, room: 0, widths: [], held: [] };

mount('[ui-pins]', {
    connect(box, ctx) {
        let cells = [];      // of the header: a column each
        let edges = [];      // {line, after, end}: how far scrolled something is under a pinned column
        let furthest = 0;
        let said = [];       // the custom properties on the box
        let scrolls = null;  // what `ui-scrolls` says
        let natural = 0;     // how wide the table is with nothing pinned, while that is more than the box has
        let stale = true;    // whether that may be another number by now
        const tops = [];     // what was scrolled down, and to where, before the pins were off for a moment
        let known = UNKNOWN;
        let lone = false;    // only the first one stays, and the others were let go
        let frame = 0;

        const say = (name, value) => {
            if (!said.includes(name)) said.push(name);
            if (box.style.getPropertyValue(name) !== value) box.style.setProperty(name, value);
        };
        const scaleOf = () => box.getBoundingClientRect().width / box.offsetWidth || 1;
        const widthsOf = (scale = scaleOf()) => cells.map((cell) => cell.getBoundingClientRect().width / scale);
        const other = (a, b) => !(Math.abs(a - b) < 0.1);

        const later = () => { frame ||= requestAnimationFrame(() => { frame = 0; measure(); }); };
        const sizes = new ResizeObserver(() => {
            // It tells of what a measure changed as well, and that is measured.
            if (scrolls === null || box.offsetWidth !== known.outer || box.clientWidth !== known.room || widthsOf().some((width, i) => other(width, known.widths[i]))) later();
        });
        // A header drawn anew, its columns pinned another way, or what is said here taken away by a morph:
        // each asks for another look. The rows that come and go do not, unless a column got another width
        // of them.
        const changes = new MutationObserver((records) => {
            stale = true;
            if (redrawn(header()) || records.some(({ type, target }) => type === 'attributes' && (target === box || cells.includes(target)))) later();
        });

        const tableOf = () => Array.prototype.find.call(box.children, (el) => el.nodeName === 'TABLE');
        const header = () => [...(tableOf()?.tHead?.rows[0]?.cells ?? [])];
        const redrawn = (now) => now.length !== cells.length || now.some((cell, i) => cell !== cells[i]);

        /**
         * Whether the table is wider than the box with nothing pinned. What is pinned has another width, more
         * or less, so the pins are off for a moment; not at every step of a window that is being resized,
         * though: a table that was wider than the box is now still is.
         */
        function overflows(outer) {
            if (!stale && natural > outer) return true;
            for (let el = scrolls === null ? null : box; el; el = el.parentElement) if (el.scrollTop > 0) tops.push([el, el.scrollTop]);
            box.removeAttribute('ui-scrolls');
            const without = box.scrollWidth - box.clientWidth > 1;
            natural = without ? box.scrollWidth : 0;
            stale = false;
            return without;
        }

        /** With the pins off the rows are of another height: what was scrolled down to is where it was again. */
        function back() {
            tops.splice(0).forEach(([el, top]) => { if (el.scrollTop !== top) el.scrollTo({ top, behavior: 'instant' }); });
        }

        function measure() {
            const now = header();
            if (redrawn(now)) {
                cells = now;
                stale = true;
                sizes.disconnect();
                [box, ...cells].forEach((el) => sizes.observe(el));
            }
            // Hidden: shown again, it is as it was, and is looked at anew.
            if (box.clientWidth === 0) {
                known = UNKNOWN;
                return;
            }
            if (scrolls !== null && !box.hasAttribute('ui-scrolls')) box.setAttribute('ui-scrolls', scrolls);

            const [outer, room, at] = [box.offsetWidth, box.clientWidth, box.scrollLeft];
            const scale = scaleOf();
            const were = widthsOf(scale);
            // The same box with other columns, or a column that no pin makes narrower with another width: the rows are others.
            if (outer === known.outer || were.some((width, i) => !known.held.includes(i) && other(width, known.widths[i]))) stale = true;

            const pins = cells.map((cell, i) => ({ i, name: cell.getAttribute('ui-pin') ?? '' }));
            const start = pins.filter((pin) => pin.name.startsWith('start-'));
            const end = pins.filter((pin) => pin.name.startsWith('end-')).reverse();
            const select = box.getAttribute('ui-pins') === 'select' ? 1 : 0;
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
            // By its outer width: whether there is a scrollbar is up to how high the rows are, and so to what is pinned.
            const first = start.slice(0, select + 1);
            const all = [...start, ...end];
            let held = outer < NARROW * rem + (lone ? SCROLLBAR : 0) ? first : all;
            if (held.length === 0 || !overflows(outer)) {
                forget();
                lone = held.length === 0 && all.length > 0;
                back();
                changes.takeRecords();
                return;
            }

            const padding = getComputedStyle(cells[held.at(-1).i]);
            const hold = () => {
                const widest = Math.min(WIDEST * rem, room * ONE, (room * (held === first ? ONE : ALL) - (select ? were[start[0].i] : 0)) / Math.max(1, held.length - select));
                say('--pin-max', `${Math.max(LEAST * rem, Math.floor(widest - parseFloat(padding.paddingInlineStart) - parseFloat(padding.paddingInlineEnd)))}px`);
                box.style.removeProperty('--pin-head');
                scrolls = held.map((pin) => pin.name).join(' ');
                if (box.getAttribute('ui-scrolls') !== scrolls) box.setAttribute('ui-scrolls', scrolls);

                return widthsOf(scale);
            };
            let widths = hold();
            if (held === all && held.reduce((taken, pin) => taken + widths[pin.i], 0) > MOST * (room - (lone ? SCROLLBAR : 0))) {
                held = first;
                widths = hold();
            }
            lone = held === first && all.length > first.length;

            // All that is read of the table as it is now comes before what is written of it: one layout.
            const high = Math.ceil(cells[0].getBoundingClientRect().height / scale);
            furthest = box.scrollWidth - box.clientWidth;
            if (box.scrollLeft !== at) box.scrollTo({ left: at, behavior: 'instant' });
            back();
            paint();

            // Where each of them stays, and how far the table scrolls before it has to.
            const sum = (from, to) => widths.slice(from, to).reduce((all, width) => all + width, 0);
            edges = [];
            for (const side of ['start', 'end']) {
                let taken = 0;
                for (const pin of held) {
                    if (!pin.name.startsWith(side)) continue;
                    say(`--pin-${pin.name}`, `${taken}px`);
                    const before = side === 'start' ? sum(0, pin.i) : sum(pin.i + 1);
                    edges.push({ line: `--pin-${pin.name}-line`, after: before - taken, end: side === 'end' });
                    taken += widths[pin.i];
                }
                say(`--pins-${side}`, `${Math.ceil(taken)}px`);
            }
            say('--pin-head', `${high}px`);
            mark(at);
            known = { outer, room, widths, held: held.map((pin) => pin.i) };
            boxes.add(paint);
            changes.takeRecords();
        }

        function paint() {
            const table = tableOf();
            // Taken out while the box is hidden, or for a moment.
            if (!table) return;
            around.observe(table, { attributes: true });
            // Its style is written here, at every step of a scroll.
            around.observe(box, { attributeFilter: ['class'] });
            for (let el = box.parentElement; el; el = el.parentElement) around.observe(el, { attributes: true });
            say('--pin-surface', surfaceOf(table));
        }

        function mark(left) {
            // A right-to-left box counts from its right edge, in negative numbers.
            const scrolled = Math.abs(left);
            for (const edge of edges) say(edge.line, (edge.end ? furthest - scrolled : scrolled) > edge.after + 0.5 ? '1' : '0');
        }

        /** A browser leaves as it is what the keyboard reached when a part of it is in sight: here the rest may be under a pinned column. */
        function reveal({ target }) {
            if (scrolls === null || !target.matches(':focus-visible')) return;
            const cell = target.closest('td, th');
            if (!cell || cell.closest('table') !== tableOf() || scrolls.split(' ').includes(cell.getAttribute('ui-pin'))) return;
            const rtl = getComputedStyle(box).direction === 'rtl';
            const outer = box.getBoundingClientRect();
            const scale = outer.width / box.offsetWidth || 1;
            const taken = (side) => parseFloat(box.style.getPropertyValue(`--pins-${side}`)) || 0;
            const left = outer.left / scale + box.clientLeft;
            const from = left + taken(rtl ? 'end' : 'start');
            const to = left + box.clientWidth - taken(rtl ? 'start' : 'end');
            const own = target.getBoundingClientRect();
            const before = from - own.left / scale;
            const after = own.right / scale - to;
            // Of one wider than the room between them its beginning is shown.
            if (before > 0 && (!rtl || after <= 0)) box.scrollLeft -= rtl ? Math.min(before, -after) : before;
            else if (after > 0) box.scrollLeft += rtl ? after : Math.min(after, -before);
        }

        function forget() {
            said.forEach((name) => box.style.removeProperty(name));
            said = [];
            edges = [];
            scrolls = null;
            known = UNKNOWN;
            lone = false;
            box.removeAttribute('ui-scrolls');
            boxes.delete(paint);
        }

        ctx.on(box, 'scroll', () => mark(box.scrollLeft), { passive: true });
        ctx.on(box, 'focusin', reveal);
        changes.observe(box, { attributes: true, attributeFilter: ['ui-scrolls', 'ui-pins', 'ui-pin'], childList: true, characterData: true, subtree: true });
        sizes.observe(box);
        measure();

        return {
            destroy() {
                sizes.disconnect();
                changes.disconnect();
                cancelAnimationFrame(frame);
                forget();
            },
        };
    },
});
