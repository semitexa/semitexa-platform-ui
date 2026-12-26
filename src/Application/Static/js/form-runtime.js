/**
 * Semitexa Platform UI — platform.form: whether it holds changes nobody saved, and the buttons the
 * area it stands in adds to its own.
 *
 * It holds changes when a field has another value than the server has: the one it was drawn with, or
 * what an accepted submit took along. A value typed and put back is no change, and a file
 * field without a file holds none. What the server puts into a field later it has as well, unless
 * it was asked in the form (a field was checked, a submit refused): that is still what was typed,
 * however the server writes it, and saved when the submit is.
 *
 * The root says so, `data-ui-form-dirty`, and when that changes `ui-form:dirty` {dirty} (bubbling),
 * so a page or a window can ask before it goes. A form that has no submit button holds none.
 *
 * An area (css/zones.css) may say what else stands at the bottom of a form that fills it, each with
 * its text: `ui-form-reset="Reset"`, `ui-form-cancel="Cancel"`; `ui-form-save="none"` hides the
 * form's own. Reset gives the fields their saved values and takes back what was said of the others.
 * Cancel is only told, `ui-form:cancel` (bubbling): whoever opened the form closes it.
 */
import { mount } from 'platform-ui/core';
import { forms } from 'platform-ui/events';

const FORM = '[data-ui-component="platform.form"][data-ui-form-aggregate]';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Nothing in it loads or runs: a place for a copy of a form.
const elsewhere = document.implementation.createHTMLDocument('');
// What was known of a form that is out of the page now: its root may be put back.
const kept = new WeakMap();

/**
 * The values the form's fields were drawn with. `form.reset()` does nothing in a document no window shows,
 * and a copied control keeps what was typed; a copied option is selected as it was drawn.
 */
function drawnValues(root) {
    const copy = elsewhere.importNode(root, true);
    copy.querySelectorAll('input:not([type="file"]), textarea').forEach((input) => {
        if (input.type === 'checkbox' || input.type === 'radio') input.checked = input.defaultChecked;
        else input.value = input.defaultValue;
    });

    return forms.values(copy);
}

/** The fields by the names a submit sends them under, each with its control or the group of them. */
function fieldsOf(root) {
    return Array.from(root.querySelectorAll('[data-ui-field-name]'), (field) => ({
        name: field.getAttribute('data-ui-field-name'),
        id: field.getAttribute('data-ui-component-instance-id'),
        input: field.querySelector('[data-ui-part="input"]'),
        verdict: field.querySelector('[data-ui-patch-target="validation-message"]'),
    })).filter(({ input }) => input);
}

/** Gives a control, or a group of them, a value as `forms.values()` reads it. */
function write(input, value) {
    const chosen = [].concat(value);
    if (input.matches('select')) Array.from(input.options).forEach((option) => { option.selected = chosen.includes(option.value); });
    else if (input.matches('input[type="checkbox"]')) input.checked = value === true;
    else if (input.matches('input, textarea')) input.value = value;
    else input.querySelectorAll('input').forEach((box) => { box.checked = chosen.includes(box.value); });
}

mount(FORM, {
    connect(root, ctx) {
        const form = root.querySelector(':scope > form');
        if (!form) return null;
        const id = root.getAttribute('data-ui-component-instance-id');
        const status = () => form.querySelector(':scope > [data-ui-patch-target="form-status"]');
        const firstStatus = status()?.textContent ?? '';
        // By the fields' names: what the server has, and, for each submit on its way, what it `took` along, as its
        // answer has made it: one may be answered after the next was sent.
        let { saved, sent } = kept.get(root) ?? { saved: {}, sent: [] };
        // What the server is changing in the page now, the innermost first (a page may draw a part again as soon as
        // it hears of another): what was in the form before, and what was asked in it that the change is an answer to.
        const updates = [];
        let dirty = false;
        let planned = false;

        const fieldWith = (instance) => fieldsOf(root).find((field) => field.id === instance);

        /** What is in the fields, and what they were drawn with: a field somebody is typing in keeps the text. */
        const contents = () => [forms.values(root), drawnValues(root)];

        /** The fields with another value than the server has; a new one has what it is drawn with. */
        function changed() {
            const fields = fieldsOf(root);
            const now = forms.values(root);
            if (fields.some(({ name }) => !Object.hasOwn(saved, name))) saved = { ...drawnValues(root), ...saved };

            return fields.filter(({ name, input }) => !same(now[name], saved[name]) && !(now[name] === '' && input.closest('[data-ui-upload-root]')));
        }

        function holdsChanges() {
            if (!form.querySelector('[type="submit"], button:not([type])')) return false;

            return form.querySelector('[data-ui-uploading]') !== null || changed().length > 0;
        }

        function tell() {
            const holds = holdsChanges();
            root.toggleAttribute('data-ui-form-dirty', holds);
            if (holds === dirty) return;
            dirty = holds;
            root.dispatchEvent(new CustomEvent('ui-form:dirty', { bubbles: true, detail: { dirty } }));
        }

        /** Once for all that happens together, and after it: a reset is told before it is done. */
        function look() {
            if (planned) return;
            planned = true;
            setTimeout(() => { planned = false; tell(); });
        }

        function addButtons() {
            const area = root.matches('[ui-fill] > *, [ui-fill] > :only-child > *') ? root.closest('[ui-fill]') : null;
            const row = form.querySelector(':scope > [data-ui-form-submit-row]');
            if (!area || !row) return;
            ['cancel', 'reset'].forEach((name) => {
                const text = area.getAttribute('ui-form-' + name);
                if (!text || row.querySelector('[data-ui-form-button="' + name + '"]')) return;
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = text;
                button.setAttribute('ui', 'button');
                button.setAttribute('ui-variant', name === 'reset' ? 'ghost' : 'outline');
                button.setAttribute('data-ui-form-button', name);
                row.prepend(button);
            });
        }

        function reset() {
            form.reset();
            // The browser gives back what was drawn, and to a hidden input nothing.
            changed().forEach(({ name, input }) => write(input, saved[name]));
            fieldsOf(root).forEach(({ input, verdict }) => {
                input.removeAttribute('aria-invalid');
                input.removeAttribute('ui-state');
                if (verdict) verdict.textContent = '';
            });
            if (status()) status().textContent = firstStatus;
            root.removeAttribute('ui-state');
            forms.reset(id);
        }

        ctx.on(root, 'click', (ev) => {
            const name = ev.target.closest('[data-ui-form-button]')?.getAttribute('data-ui-form-button');
            if (name === 'reset') reset();
            if (name === 'cancel') root.dispatchEvent(new CustomEvent('ui-form:cancel', { bubbles: true }));
        });
        ['input', 'change'].forEach((name) => ctx.on(root, name, look));
        // A submit is the one event a form sends of its own.
        ctx.on(document, 'semitexa:ui-event:dispatching', ({ detail: { captured } }) => {
            if (captured.instanceId === id) sent = [...sent.filter(({ asked }) => !asked.done), { asked: captured.asked, took: forms.values(root) }];
        });
        ctx.on(document, 'semitexa:ui-update:before', ({ detail: { captured } }) => {
            const asked = captured?.asked?.in === root ? captured.asked : null;
            updates.unshift({ asked, submit: sent.find((submit) => submit.asked === asked), field: fieldWith(asked?.by), before: contents() });
        });
        // What the submit took along, as its answer has made it: whatever else is in a field by now came there while
        // it was on its way. A page that saves the form in a way of its own has saved what is there.
        ctx.on(root, 'ui-form:accepted', () => {
            saved = { ...(updates[0]?.submit?.took ?? forms.values(root)) };
            // At once: the answer may leave the page next.
            tell();
        });
        ctx.on(document, 'semitexa:ui-update:after', ({ detail: { keptValues, patch } }) => {
            const { asked, submit: its, field, before: [was, wasDrawn] } = updates.shift();
            if (!keptValues) {
                const [now, drawn] = contents();
                // A value it sets is written, also where the person has typed the very same meanwhile.
                const set = patch?.op === 'setValue' ? fieldWith(patch.target?.instance)?.name : undefined;
                Object.keys(now).forEach((name) => {
                    const written = (name === set && same(now[name], patch.value)) || !same(now[name], was[name]);
                    if (!asked && (written || !same(drawn[name], wasDrawn[name]))) saved[name] = written ? now[name] : drawn[name];
                    // What a field is told of itself, or in answer to another submit, is what was sent, if that was
                    // in it; what it fills in another was not.
                    if (written) sent.forEach((submit) => {
                        if (!asked || its === submit || ((its || field?.name === name) && same(was[name], submit.took[name]))) submit.took[name] = now[name];
                    });
                });
            }
            addButtons();
            look();
        });
        ctx.on(form, 'reset', () => {
            // By the server it is a new start; a person who resets a form has saved nothing.
            if (updates.length > 0) saved = drawnValues(root);
            // An upload takes its ticket back in a timer of its own.
            setTimeout(look);
        });
        // What the browser put back after a reload or by its Back button was typed, and not saved.
        ctx.on(window, 'pageshow', look);

        addButtons();
        look();

        // A form that is gone holds nothing.
        return {
            destroy() {
                kept.set(root, { saved, sent });
                if (dirty) document.dispatchEvent(new CustomEvent('ui-form:dirty', { detail: { dirty: false } }));
            },
        };
    },
});
