/*
 * platform.calendar runtime.
 *
 * Mounts every `[data-ui-calendar]` shell (core.mount), subscribes the events
 * feed for the visible month on the page's KISS stream (first frame = initial
 * events, later frames = live re-runs the ORM auto-publishes on any
 * create/update/delete),
 * and renders a month grid + selected-day agenda + a create/edit editor.
 * Mutations POST to the save/delete routes. Month-start = Monday.
 */
// ES module: shared helpers arrive through the import map ('platform-ui/*'
// -> fingerprinted URLs) — import order guarantees both are initialized
// before this executes; no manual load-order contract to uphold.
import { esc, fetchJson, openFeedChannel, mount, wordsOf } from 'platform-ui/core';
import {
  ymd, hm, startOfDay, addDays, startOfMonth,
  gridDays, localDatetimeValue, inLanguageOf
} from 'platform-ui/dates';

(function () {
  'use strict';
  window.SemitexaUi = window.SemitexaUi || {};
  if (window.SemitexaUi.calendar) return;
  window.SemitexaUi.calendar = { version: 1 };

  // Teardown per root; the one element lifecycle (core.mount) calls it when
  // the root leaves the page — a navigation swap, a morph, a removal.
  var releaseOf = new WeakMap();

  function initCalendar(root) {
    if (root.__uicalBooted) return;
    root.__uicalBooted = true;

    var endpoint = root.getAttribute('data-ui-calendar-endpoint') || '/platform/calendar/events';
    var saveUrl = root.getAttribute('data-ui-calendar-save') || (endpoint + '/save');
    var deleteUrl = root.getAttribute('data-ui-calendar-delete') || (endpoint + '/delete');
    var userId = root.getAttribute('data-ui-calendar-user') || '';
    var names = inLanguageOf(root);
    var word = wordsOf(root, 'data-ui-calendar-words');
    /** Every text here goes into markup, and a site may word it as it likes. */
    function say(key, english, values) { return esc(word(key, english, values)); }

    var S = {
      released: false,
      cursor: startOfMonth(new Date()),
      selected: startOfDay(new Date()),
      events: [],
      channel: null,
      asked: 0, // pulls so far, and the newest whose events, or newer live ones, are shown
      shown: 0,
      editing: null, // null | { id?, ... } while the editor is open
    };

    root.classList.add('uical');
    root.addEventListener('click', onClick);
    root.addEventListener('submit', onSubmit);
    releaseOf.set(root, function () {
      // The FLAG, not just the close. An in-flight fetchJson can resolve
      // after this calendar has been detached and released, and its
      // continuation calls load() — which opens a NEW channel on a root
      // nobody holds a registry entry for any more, so no later navigation
      // can ever close it.
      S.released = true;
      if (S.channel) { S.channel.close(); S.channel = null; }
    });
    render();
    load();

    // ---- data / live ----
    function rangeParamsObject() {
      var days = gridDays(S.cursor);
      var p = {
        from: ymd(days[0]) + 'T00:00:00',
        to: ymd(addDays(days[41], 1)) + 'T00:00:00'
      };
      if (userId) p.userId = userId;
      return p;
    }

    function rangeQuery() {
      var p = rangeParamsObject();
      return Object.keys(p).map(function (key) {
        return encodeURIComponent(key) + '=' + encodeURIComponent(p[key]);
      }).join('&');
    }

    function applyEnvelope(envelope) {
      S.events = (envelope && envelope.data) ? envelope.data : [];
      render();
    }

    // The no-stream path: one plain JSON pull of the same window.
    function pullOnce() {
      if (S.released) { return; }
      var asked = ++S.asked;
      var range = rangeQuery();
      fetch(endpoint + '?' + range, {
        headers: { 'Accept': 'application/json' },
        credentials: 'same-origin'
      })
        .then(function (r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.json(); })
        .then(function (envelope) { if (!S.released && asked > S.shown && range === rangeQuery()) { S.shown = asked; applyEnvelope(envelope); } })
        .catch(function () { /* leave the last render standing */ });
    }

    // The transport is openFeedChannel's, not this file's: the feed rides the
    // page's KISS stream, subscribed through HUG by name with the CURRENT
    // month as its params; a page without a KISS session pulls once.
    function load() {
      // A released calendar opens nothing. An in-flight write can resolve
      // after this root was detached and let go of, and its continuation calls
      // load() — which would open a channel on a node no registry entry holds
      // any more, so nothing could ever close it again.
      if (S.released) { return; }

      // A month change is a view change on the live subscription.
      if (S.channel && S.channel.mode() === 'shared') {
        S.channel.view(rangeParamsObject());
        return;
      }
      if (S.channel) { try { S.channel.close(); } catch (e) { /* already gone */ } S.channel = null; }

      // `data-ui-calendar-live="0"` opts out of the live feed and just pulls
      // events once (the single-user OS calendar).
      if (root.getAttribute('data-ui-calendar-live') === '0') {
        pullOnce();
        return;
      }

      S.channel = openFeedChannel({
        feed: root.getAttribute('data-ui-calendar-feed') || 'platform-ui.calendar.events',
        params: rangeParamsObject,
        dataEvent: 'ui.collection.data',
        errorEvent: 'ui.collection.error',
        onData: function (envelope) { S.shown = S.asked; applyEnvelope(envelope); },
        onError: function () { /* leave the last render standing */ },
        onPull: pullOnce
      });
    }

    // ---- render ----
    function eventsForDay(day) {
      var key = ymd(day);
      return S.events.filter(function (e) {
        var s = ymd(new Date(e.starts_at));
        var en = ymd(new Date(e.ends_at));
        return key >= s && key <= en;
      }).sort(function (a, b) { return new Date(a.starts_at) - new Date(b.starts_at); });
    }

    function render() {
      root.innerHTML =
        headHtml() +
        '<div class="uical__body">' + monthHtml() + agendaHtml() + '</div>' +
        (S.editing ? editorHtml() : '');
      var ed = root.querySelector('#uical-title-input');
      if (ed) ed.focus();
    }

    function headHtml() {
      return '<div class="uical__head">' +
        '<div class="uical__nav">' +
        '<button type="button" class="uical__btn" data-cal="prev" aria-label="' + say('previous_month', 'Previous month') + '">‹</button>' +
        '<button type="button" class="uical__btn" data-cal="today">' + say('today', 'Today') + '</button>' +
        '<button type="button" class="uical__btn" data-cal="next" aria-label="' + say('next_month', 'Next month') + '">›</button>' +
        '</div>' +
        '<div class="uical__title">' + esc(names.month(S.cursor)) + '</div>' +
        '<button type="button" class="uical__btn uical__btn--go" data-cal="new">＋ ' + say('new_event', 'New event') + '</button>' +
        '</div>';
    }

    function monthHtml() {
      var days = gridDays(S.cursor);
      var todayKey = ymd(new Date());
      var selKey = ymd(S.selected);
      var month = S.cursor.getMonth();
      var head = '<div class="uical__weekdays">' +
        names.weekdays('short').map(function (w) { return '<div>' + esc(w) + '</div>'; }).join('') + '</div>';
      var cells = days.map(function (day) {
        var key = ymd(day);
        var evs = eventsForDay(day);
        var chips = evs.slice(0, 3).map(function (e) {
          return '<button type="button" class="uical__chip" data-cal="edit" data-id="' + esc(e.id) + '" style="' + chipStyle(e.color) + '">' +
            (e.all_day ? '' : '<span class="uical__chip-t">' + esc(hm(new Date(e.starts_at))) + '</span> ') +
            esc(e.title) + '</button>';
        }).join('');
        var more = evs.length > 3 ? '<div class="uical__more">' + say('more', '+{count} more', { count: evs.length - 3 }) + '</div>' : '';
        var cls = 'uical__day' +
          (day.getMonth() !== month ? ' is-other' : '') +
          (key === todayKey ? ' is-today' : '') +
          (key === selKey ? ' is-selected' : '');
        return '<div class="' + cls + '" data-cal="day" data-day="' + key + '">' +
          '<div class="uical__daynum">' + day.getDate() + '</div>' +
          '<div class="uical__chips">' + chips + more + '</div></div>';
      }).join('');
      return '<div class="uical__month">' + head + '<div class="uical__weeks">' + cells + '</div></div>';
    }

    function agendaHtml() {
      var evs = eventsForDay(S.selected);
      var list = evs.length === 0
        ? '<div class="uical__empty">' + say('empty', 'Nothing planned.') + '</div>'
        : evs.map(function (e) {
          var time = e.all_day ? word('all_day', 'All day') : (hm(new Date(e.starts_at)) + '–' + hm(new Date(e.ends_at)));
          return '<button type="button" class="uical__item" data-cal="edit" data-id="' + esc(e.id) + '">' +
            '<span class="uical__dot" style="background:' + esc(colorOf(e.color)) + '"></span>' +
            '<span class="uical__item-time">' + esc(time) + '</span>' +
            '<span class="uical__item-title">' + esc(e.title) + (e.location ? ' · ' + esc(e.location) : '') + '</span></button>';
        }).join('');
      return '<div class="uical__agenda"><div class="uical__agenda-head">' + esc(names.day(S.selected)) + '</div>' +
        '<div class="uical__agenda-list">' + list + '</div>' +
        '<button type="button" class="uical__btn uical__btn--go uical__agenda-new" data-cal="new">＋ ' + say('new_on_day', 'New on this day') + '</button></div>';
    }

    function editorHtml() {
      var e = S.editing;
      return '<div class="uical__overlay" data-cal="cancel-bg">' +
        '<form class="uical__editor" data-cal-editor>' +
        '<div class="uical__editor-head">' + (e.id ? say('edit_event', 'Edit event') : say('new_event', 'New event')) + '</div>' +
        '<label class="uical__f"><span>' + say('title', 'Title') + '</span><input id="uical-title-input" name="title" value="' + esc(e.title || '') + '" maxlength="200" required></label>' +
        '<label class="uical__f uical__f--check"><input type="checkbox" name="allDay"' + (e.all_day ? ' checked' : '') + '> ' + say('all_day', 'All day') + '</label>' +
        '<div class="uical__row">' +
        '<label class="uical__f"><span>' + say('start', 'Start') + '</span><input type="datetime-local" name="startsAt" value="' + esc(e.startsAt) + '" required></label>' +
        '<label class="uical__f"><span>' + say('end', 'End') + '</span><input type="datetime-local" name="endsAt" value="' + esc(e.endsAt) + '" required></label>' +
        '</div>' +
        '<label class="uical__f"><span>' + say('location', 'Location') + '</span><input name="location" value="' + esc(e.location || '') + '" maxlength="200"></label>' +
        '<label class="uical__f"><span>' + say('notes', 'Notes') + '</span><textarea name="notes" rows="2">' + esc(e.notes || '') + '</textarea></label>' +
        '<label class="uical__f"><span>' + say('colour', 'Colour') + '</span><select name="color">' +
        [
          ['blue', say('blue', 'Blue')], ['green', say('green', 'Green')], ['amber', say('amber', 'Amber')],
          ['red', say('red', 'Red')], ['violet', say('violet', 'Violet')], ['slate', say('slate', 'Slate')]
        ].map(function (c) {
          return '<option value="' + c[0] + '"' + (e.color === c[0] ? ' selected' : '') + '>' + c[1] + '</option>';
        }).join('') + '</select></label>' +
        '<div class="uical__editor-actions">' +
        (e.id ? '<button type="button" class="uical__btn uical__btn--danger" data-cal="delete" data-id="' + esc(e.id) + '">' + say('delete', 'Delete') + '</button>' : '<span></span>') +
        '<span class="uical__spacer"></span>' +
        '<button type="button" class="uical__btn" data-cal="cancel">' + say('cancel', 'Cancel') + '</button>' +
        '<button type="submit" class="uical__btn uical__btn--go">' + say('save', 'Save') + '</button>' +
        '</div></form></div>';
    }

    function colorOf(c) {
      var map = { blue: '#37b7ff', green: '#34d399', amber: '#f5c451', red: '#ff6b82', violet: '#a78bfa', slate: '#94a3b8' };
      return map[c] || map.blue;
    }
    function chipStyle(c) {
      var col = colorOf(c);
      return 'border-left:3px solid ' + col + ';';
    }

    // ---- interactions ----
    function editorDefaultsFor(day) {
      var start = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0);
      var end = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 10, 0);
      return { title: '', all_day: false, startsAt: localDatetimeValue(start), endsAt: localDatetimeValue(end), location: '', notes: '', color: 'blue' };
    }
    function openEditFor(id) {
      var e = S.events.filter(function (x) { return x.id === id; })[0];
      if (!e) return;
      S.editing = {
        id: e.id, title: e.title, all_day: !!e.all_day,
        startsAt: localDatetimeValue(new Date(e.starts_at)),
        endsAt: localDatetimeValue(new Date(e.ends_at)),
        location: e.location || '', notes: e.notes || '', color: e.color || 'blue',
      };
      render();
    }

    function onClick(ev) {
      var t = ev.target.closest('[data-cal]');
      if (!t) return;
      var act = t.getAttribute('data-cal');
      if (act === 'prev') { S.cursor = new Date(S.cursor.getFullYear(), S.cursor.getMonth() - 1, 1); render(); load(); }
      else if (act === 'next') { S.cursor = new Date(S.cursor.getFullYear(), S.cursor.getMonth() + 1, 1); render(); load(); }
      else if (act === 'today') { S.cursor = startOfMonth(new Date()); S.selected = startOfDay(new Date()); render(); load(); }
      else if (act === 'day') { S.selected = new Date(t.getAttribute('data-day') + 'T00:00:00'); render(); }
      else if (act === 'new') { S.editing = editorDefaultsFor(S.selected); render(); }
      else if (act === 'edit') { ev.stopPropagation(); openEditFor(t.getAttribute('data-id')); }
      else if (act === 'cancel' || act === 'cancel-bg') { if (act === 'cancel-bg' && ev.target !== t) return; S.editing = null; render(); }
      else if (act === 'delete') { del(t.getAttribute('data-id')); }
    }

    function onSubmit(ev) {
      var form = ev.target.closest('[data-cal-editor]');
      if (!form) return;
      ev.preventDefault();
      var fd = new FormData(form);
      // A datetime-local value is local wall-clock without an offset; convert it
      // to a full instant so the server stores the right UTC time and display
      // round-trips back to the same wall-clock (no timezone drift).
      var toIso = function (v) { var d = new Date(v); return isNaN(d.getTime()) ? v : d.toISOString(); };
      var body = {
        title: (fd.get('title') || '').trim(),
        startsAt: toIso(fd.get('startsAt') || ''),
        endsAt: toIso(fd.get('endsAt') || ''),
        allDay: fd.get('allDay') ? '1' : '0',
        location: fd.get('location') || '',
        notes: fd.get('notes') || '',
        color: fd.get('color') || 'blue',
      };
      if (S.editing && S.editing.id) body.id = S.editing.id;
      if (userId) body.userId = userId;
      if (!body.title) return;
      post(saveUrl, body);
    }

    function del(id) {
      if (!id) return;
      post(deleteUrl, { id: id });
    }

    function post(url, body) {
      // fetchJson sends the X-CSRF-Token header — CsrfListener rejects
      // authenticated writes without it.
      fetchJson(url, { method: 'POST', body: body }).then(function (res) {
        if (!res.ok) {
          if (typeof console !== 'undefined' && console.warn) {
            console.warn('[semitexa-ui] calendar write failed', res.status, res.data);
          }
          return;
        }
        S.editing = null;
        // The SSE stream re-runs on the auto-published invalidation; reload too
        // for immediate feedback if the stream is degraded.
        load();
        render();
      }).catch(function (err) {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[semitexa-ui] calendar write failed', err);
        }
      });
    }
  }

  mount('[data-ui-calendar]', {
    connect: function (root) {
      initCalendar(root);
      var release = releaseOf.get(root);
      return {
        destroy: function () {
          root.__uicalBooted = false;
          if (release) { try { release(); } catch (e) { /* a teardown must not block the next one */ } }
        }
      };
    }
  });
})();
