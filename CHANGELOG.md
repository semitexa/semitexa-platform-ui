# Changelog

Changes to `semitexa/platform-ui` that a consuming application can notice. Sections are
`## <version> — <date>` (newest first); `## Unreleased` collects changes until the
next release tag. This file is machine-read by `update:changelog` and the OS
"What's new" surface — keep entries short and operator-facing.

## 2027.01.02.1823 — 2027-01-02

### Added
- A table wider than its place keeps its first column and its actions in sight, and the rest scrolls between them: `platform.grid`, and so every CRUD
  screen and list of the OS, and `platform.table` with a column keyed `actions`. The checkboxes stay with the first column; an id that is only an id
  does not count as one. In a place as narrow as a phone only the first column stays, and takes no more than half of it. A table that fits looks as before.
  A column says otherwise with `Field::text('total')->pinEnd()`, `->pinStart()` or `->unpin()`, in a contract's `ui.columns` with
  `pin: 'start' | 'end' | 'none'`, and in `columns` of `platform.table` with the same `pin`. Markup of your own takes `ui-pins`, `ui-pin` and
  `{{ asset_require('platform-ui:js:pinned-columns') }}`. A project's CSS or test that looked for a cell's content right in its `td` finds it in
  a `<div ui-pin-box>` in the columns that stay, and a `background-image` it gives such a cell gives way while the table is scrolled.

### Fixed
- A live update of a grid leaves the rows that did not change alone. Every row under a changed one was taken out and put back: what had the focus
  in it lost it, and an open menu closed. In Safari each update threw the list, and the page it is in, back to its start; now they stay where they were.

## 2026.12.30.0435 — 2026-12-30

### Fixed
- On a PHP without the mbstring extension a component that keeps its value in the address (`#[UiUrl]`) died when that value was
  sent: `mb_strcut()` is in no polyfill.
- A form, a grid's action or an event of a component of an application that the site turned off no longer writes. A window opened before that kept its form, and what a form sends comes by an address that is part of no application, so nobody asked the site. Put `#[PartOfApp(<the application's class>)]` on the class that runs. The form or the grid then says that the application is not open to the visitor, and an event of a component is answered with 403 `app_closed`. A class without it is as before.
- Options of a segmented control that do not fit beside each other go on in the next row. They stood outside the bar, and a page scrolled
  sideways on a phone. One with icons only stays in one row.
- The commands that ask a model about a skin (`skins:generate --prompt`, `skins:refine --prompt`, `skins:explain-prompt`, `skins:eval:run`) ask
  the one that is in use: a connection stored in "AI providers" first, then the one `LLM_BACKEND` names. They asked one and the same
  provider with its key of `.env`, whatever was chosen. A stored key that cannot be used is named as the reason.
- A file field that a script takes off the page during its upload and puts back later sends the file again. Its form waited for the upload
  that had ended with the field, and was never sent.
- A picture picked while its form is being sent no longer leaves the form's button disabled for good, and somebody else's lock on a field of
  a collaborative form that comes at that moment stays. The scripts that disable a control share one count of who holds it: `lock()`,
  `unlock()` and `isLocked()` of `platform-ui/core`. What the server draws disabled meanwhile is disabled when the last one lets go, and a
  collaborative form whose script is started anew no longer keeps a field locked for good.

## 2026.12.29.1016 — 2026-12-29

### Added
- A dashboard widget may say at each draw whether it is for this visitor (`UiWidgetForVisitorInterface`): one of an application the site turned off, for example. A widget that says no, or cannot say, is left out as one without its permission is: no card, nothing computed, nothing watched.

### Fixed
- The app shell on a phone: the button that opens the navigation has its size again. A top bar short of room took it from the button, down to
  nothing, and the search box lay over the name and the controls beside it. The search box is only its icon there, and the name is cut short.
- A chosen file stays with the field it was chosen in. When a component was drawn again after five minutes and had another
  upload field in the same place, that field showed the file as its own, and the form was then sent without it.
- A grid writes its dates in the language of the page, as the calendar does, and not in the browser's own. Both write them as
  the visitor's browser does where it speaks that language too: `31 May 2026` for `en-GB` on a page in English.
- A table's own action above its rows looks like a button, as the same action does in a row: it was drawn as plain text. The label of a from–to filter stands as far from its inputs as the labels beside it.

### Changed
- A form speaks the language of its page: what its rules say of a field, its submit button, its status line, the refusal of
  an old token, and the notices of a page that lost its connection. English and Ukrainian come with the package; another
  language gives the keys `platform-ui.check.*`, `platform-ui.form.*` and `platform-ui.page.*` in its own pack; until it does,
  they are said in the site's fallback language, or else in English. A text the application gives (`validMessage`, a rule's
  message, `submitText`, `statusInitialMessage`) is said as it is.

## 2026.12.27.0436 — 2026-12-27

### Fixed
- A live page is live again after the application restarts. The browser asks for a broken stream
  once more by itself, and gives it up at the first answer that is none: the 502 of a proxy during
  the restart, or a 429 of the limit of streams per address. The page then stayed as it was until
  its tab was left and opened again. It opens the stream again after 5 and 15 seconds, then as
  before (30 seconds up to 5 minutes), and goes on from where it was.
- One refused stream no longer costs a page all its later answers. A page without a live stream
  opens a short one for each answer; when that was refused, a form said nothing after it was saved,
  and neither did anything else on the page until it was loaded again. The page asks for it four
  times in about 40 seconds, first after about half a second, and says when the answer did not come.
- A short stream that is refused no longer takes the live rows of a table on the same page with it.
- A table without a search field no longer takes a search from its address (`<name>-q`). It asked
  for the rows with it, showed too few, and nothing on the page could take it back, "Clear" included.
- A tab that comes to the front opens a refused stream at once, not at the end of its wait.

## 2026.12.26.2232 — 2026-12-26

### Fixed
- A form is free again once all of its answer is here. It took typing and a press as soon as its
  request was answered, a moment before the page's stream brought the rest: what was typed in that
  moment went when the form emptied itself, and a form saved again in it was refused with "Submit
  security check failed. Please reload the form and try again." Where the stream does not bring the
  rest, the form is free 1.5 seconds after the answer.

## 2026.12.26.0253 — 2026-12-26

### Fixed
- A form no longer takes typed text for saved when the page's stream lags behind: the acceptance of
  one submit, come after the next was sent and refused, counted as that of the next, and a window
  with the form closed without its question.
- Where the server's stream failed in the middle of an answer, the page did some of it twice: a row
  was added two times, and a form emptied for the next entry was emptied again under what had been
  typed by then. It now does each part once, however it comes.

## 2026.12.25.2139 — 2026-12-25

### Added
- `platform.form` fills an area too. Alone in an element that says `ui-fill`, but for headings and
  lines of text, it keeps its title and what it says of a submit at the top and its buttons at the
  bottom, and only its fields scroll. Beside anything more it is a part of the page, as it was: say
  `main: true` for the one form the page is about, and its buttons and its status stay at the edges
  of the area while all of the page scrolls between them.
- The area names what else stands beside a form's own button: `ui-form-reset="Reset"`,
  `ui-form-cancel="Cancel"`; `ui-form-save="none"` hides the button that saves. Reset gives the
  fields the values that are saved. Cancel only tells, `ui-form:cancel`: closing is up to whoever
  opened the form.
- A form says whether it holds changes nobody saved: `data-ui-form-dirty` on its root, and
  `ui-form:dirty` when that changes. After a submit the server accepted, and after a reset, it holds
  none. What your handler puts into a field in answer to something asked in the form (a field was
  checked, a submit refused) still counts as typed; put there for any other reason, also by a
  listener of yours to an event the server dispatched, it is saved.
- `semitexa:ui-update:before` and `semitexa:ui-update:after` on `document` stand around every change
  the server makes to the page that can reach a field: not around an attribute it sets, nor a text,
  unless that is a textarea's or replaces fields.
- `--fill-margin` on an area takes it to the edges of a page that pads itself, and
  `ui-zone="middle" ui-fill` makes the middle of one an area of its own: a page with a top and a
  bottom around a grid or a form that fills the rest.

### Changed
- The title and the description of `platform.form` stand in one element, `[ui-zone="top"]`: CSS of
  your own that names them as children of the form's root needs that step.
- A grid and a form side by side in an area are both parts of the page; before, the grid filled what
  the form left. Say `main: true` for the form the page is about, or give the grid an area of its own.
- An area has no container name of its own any more (`@container ui-zones`). A grid or a form that
  fills one is a container you can ask by its name: `@container ui-grid (…)`, `@container ui-form (…)`.

## 2026.12.25.0702 — 2026-12-25

### Added
- `platform.grid` fills an area you give it. Put one grid right in an element that says `ui-fill`: its
  filters stay at the top, its pages at the bottom, and only the rows scroll, under a header that
  stays. The area is as high as its parent, or as `--fill-height` on it says. Where it is as narrow
  as a phone the search stays and a button opens the other filters. Without `ui-fill` a grid is as it
  was.
- Your own markup can fill such an area too: `ui-zones` on its root, `ui-zone="top"`, `"middle"` and
  `"bottom"` on the parts right in it, and `asset_require('platform-ui:css:zones')`.

### Changed
- `platform.calendar` and `platform.date-field` speak the language of the page: their words come
  from `platform-ui.calendar.*` and `platform-ui.date_field.*` (English and Ukrainian are shipped),
  the names of days and months from the browser, in the language of the nearest `lang`.

### Fixed
- A tab left open over a release showed pages without their grid or calendar: in the app shell the
  next page's scripts ran on the core the tab was opened with. A page of another release, and one
  whose script does not run in the tab, is loaded whole now. Update `semitexa/ssr` together with
  this package: its same release does it for the tabs that are open already.
- On a page with the language in its address (`/uk/…`) what it asked for afterwards came in the
  site's default language: the column labels and refusals of a grid, what a live island or a feed
  drew again. `platform.grid` and `platform.calendar` ask at the address of the page's language, and
  the page's live stream is opened in it.
- On a phone the calendar's buttons stay on one line; what does not fit goes to the next row.
- After five minutes on a page a form was sent empty and said it was accepted, with its fields gone;
  an action in a grid took the whole table away; a file just chosen was refused. The form now goes
  with everything typed in it, the grid keeps its rows and its selection, the file is taken. The
  same holds for your own component with something in its slots. One your script fills says so in
  its template: `ui_event_manifest(_ui_instance, renew: true)`. An authorizer that is a
  `UiRefreshAuthorizerInterface` is asked before its events are signed again too. A form or a grid
  open since before the update says that it is out of date, with what was typed still in it.

## 2026.12.24.0813 — 2026-12-24

### Changed
- `platform.grid` speaks the language of the page: its own words come from
  `platform-ui.grid.*` (English and Ukrainian are shipped; a module's own pack
  can add a language). A language without them reads the site's fallback language,
  English unless `LOCALE_FALLBACK` says otherwise.
- The grid's filters fit one row with plain labels. A choice in a list applies
  at once, `Clear` shows while something is filtered, and the number of rows
  shown, the pages and the rows per page stand under the table.

### Fixed
- A grid whose subscription the server refused stayed empty without a word. It now reads its rows without the live stream, and
  the console names the feed and the reason. The feed is asked for again when the stream reconnects.

## 2026.12.02.0845 — 2026-12-02

### Fixed
- A live page whose stream the server refused before it connected (a 429 at
  `SSE_MAX_CONN_PER_IP`: visitors behind one NAT share it) no longer stops
  updating for good after one pull. Its feeds pull, the stream opens again
  after 30 s, then 1, 2, 4 and 5 min (with jitter), and the feeds go live once
  it connects. After six refused retries the feeds stop and the page hears
  `semitexa:ui-sse:unavailable` with `retrying: false`; each wait is announced
  with `retrying: true` and `retryInMs`.

## 2026.11.25.0522 — 2026-11-25

### Fixed
- A page's later SSE streams no longer carry its deferred request id: the drain
  reopened for each streamed answer, and the live stream a subscriber opens. The
  id belongs to the page's first stream only and expires after 120 s, and a
  stream whose bind token no longer matches is refused before its queued answers
  are sent.
- A page with deferred content in drain mode now receives a streamed UI answer
  that comes after its first stream closed. Nothing opened another drain for
  it, so the answer stayed queued on the server. An answer that comes while the
  first stream is still open waits for its close, which opens one drain.

## 2026.11.23.1215 — 2026-11-23

### Fixed
- FieldLock: a field lock whose answer is lost is no longer held forever. When
  `lock.acquire` failed, or its answer had not come, and the server had granted
  it, the next snapshot naming this person as the holder was taken for a lock an
  earlier page held: it was renewed every 10 s until the page closed, so nobody
  else could have the field, and the change that asked for the lock was never
  sent. Such a snapshot is now the answer: the change is sent, and the lock is
  released once the edit settled when nobody is in the field. A failed request
  no longer drops the change at once: another request may still send it, or a
  snapshot say the failed one was granted. The first snapshot that does neither
  drops it, as before. A snapshot naming someone else as the field's holder now
  refuses a change waiting for the lock in a field nobody is in, whatever its
  request: the input goes back to the draft's value, so the app's form post
  carries the holder's text. A page that asked for no lock still takes a
  snapshot's word that its person holds one.

## 2026.11.23.0659 — 2026-11-23

### Fixed
- A late request no longer puts an older value back into a collaborative form's
  draft. Field edits were ordered only by when they arrived, and two cases stayed
  open: the value a page sends as it is hidden races the edit still in flight,
  and an edit the page gave up on after 10 s can still be processed, after the
  newer value. Every `field.edit` now carries `seq` (one count per page) and
  `runtime` (the page's id), and the draft keeps the highest sequence stored per
  field and page, written in the same step as the value. An older edit is
  refused (422, `field_edit_superseded`), which the runtime takes as an answer
  and does not send again; the same edit arriving twice is acknowledged and
  written once. Only edits of one page are compared: two people, and two tabs
  of one person, stay ordered by arrival. The order ends with the draft.
  **Schema:** `form_collab_draft` gains the nullable column `edit_marks_json`.
  Run `bin/semitexa update` (it runs `orm:sync`) BEFORE the new code serves
  requests: until the column exists every write to a draft fails.
  **Own draft store:** ordering is
  the new, optional `FormCollabOrderedDraftStoreInterface`; a store that
  implements only `FormCollabDraftStoreInterface` keeps working and keeps
  arrival order.
- A collaborative form keeps saving after its page has been open five minutes.
  Its events carry signed contexts that live `SignedContext::DEFAULT_TTL_SECONDS`
  and nothing renewed them: past that every edit, lock and presence ping was
  refused (422, `Signed context expired.`) with nothing shown. The manifest now
  carries a `renew` context, signed for a day for the session, tenant and
  visitor the page was drawn for. When an event is refused as expired the
  runtime sends it as `manifest.renew`, gets the same event contexts signed
  again, subscribes the document feed with the new one and sends the refused
  event once more. An expired context is still refused. An application's
  `UiInteractionAuthorizerInterface` is asked for the renewal as for any event
  (part `manifest`, event `renew`): one that allows events by name has to
  allow this one. It is then asked about every event of the form's mode
  (`field.edit`, the lock events, ...) with the form's scope in `config`, as if
  each were being sent, and one denial refuses the renewal (403,
  `collab_renew_forbidden`): the rule an application has for edits governs
  renewals too, so access that ended while the tab was open ends with the
  contexts the page holds, not a day later. The replay store gives a renewal
  what it gives any event and no more: one event id is answered once, for at
  most 600 s; a new event id renews again, by design. A renewal the server
  refuses (signed out or into another account, access ended, a day gone) is
  not asked again: the status host gets `data-state="expired"` and the form
  dispatches `semitexa:collab:expired`, for the page to ask for a reload. One
  that got no answer (the network, a 5xx, a 429) is asked again by the next
  expired event, five seconds later at the earliest. The value of a field
  refused meanwhile stays pending and goes with the renewal that succeeds,
  unless a newer one was typed or arrived from another editor meanwhile; a
  refusal whose body arrives after a newer value of the field was typed sends
  nothing.

## 2026.11.20.0326 — 2026-11-20

### Fixed
- A FieldLock field changed twice without focus (a script choosing an option,
  then another) sends both changes. The second one was sometimes lost, about
  one time in three: a snapshot published while the first change held the
  field's lock arrived after its release, the page took the lock as still
  held, sent the second change with no lock (422 `field_locked`) and never
  asked again. A lock this page released is no longer brought back by a
  snapshot; it is held again only once the page asked for it. And an edit the
  server answers with `field_locked` now asks for the field's lock once and
  is sent again; refused a second time, or the lock refused, it ends as a
  change of a field another participant holds does. A change the form's own
  post carried is not sent again after a late `field_locked`: the post has it.

## 2026.11.20.0112 — 2026-11-20

### Fixed
- A FieldLock field changed without focus is sent live. Only focus took a
  field's lock, so a field a page script filled (an autocomplete setting a
  `<select>` and dispatching `input`) or a script chose an option in was
  queued until someone focused it, and the co-editors saw it only after the
  save. Such a change on a free field now takes the field's lock itself, sends
  the edit and releases the lock once the edit settled, as blur does. A focused
  field already holds its lock: typing is unchanged. The lock is also released
  when focus left the field before the server granted it; it used to stay held
  until the page was closed. A change waiting for its lock is not replaced by
  a snapshot that arrives first.
  Known limits: a second focus or change without focus while a `lock.acquire`
  is on the way posts another `lock.acquire`, as before. A `lock.acquire`
  that never answers leaves the change queued, and its input closed to
  snapshots, until the field asks again (another change, or a focus unless a
  snapshot already shows the lock as this participant's). A `lock.acquire`
  answered with a failure drops a change made without focus: the input keeps
  the value, and it is not sent. When the answer is lost while a snapshot
  shows this participant holding the field, the lock is renewed and the change
  is not sent (tk-collab-lost-acquire-answer-keeps-a-lock-renewed).
  A change without focus of a field another participant holds (FieldLock), or
  of any field while another participant holds the form (FormLock), is not
  sent, and no longer goes out later when the lock becomes free; the input
  goes back to the draft's value, since the app's form post would carry what
  the script wrote over what the holder typed.
  FormLock is otherwise unchanged, on purpose: a change without focus does not
  take the whole-form lock (that would make every co-editor's form read-only
  for a script). It is sent at once when this participant holds the form, and
  otherwise with the lock their next focus takes.

## 2026.11.19.1915 — 2026-11-19

### Fixed
- A collaborative form no longer lets an older value of a field overwrite the
  one typed last while the editor stays on the page. Each keystroke was its
  own request carrying the whole value, and a request that arrived late
  overwrote a newer one in the shared draft. A field now has one edit in
  flight and the latest value follows when it settles. An edit with no answer
  in 10 s is aborted; a value that failed (network, timeout, 5xx) is sent
  again at once, then on up to three presence heartbeats, then dropped.
  A lock release waits for the field's edits, at most 25 s, and tries a failed
  value once more first. This is best effort: when that try fails too, or the
  wait runs out, the lock is released and the value is not in the draft.
  When the page is hidden the latest value and a waiting release go out at
  once with `keepalive`, except for the fields the app's own form post
  carried: the post carries their values, and an edit arriving behind the
  save would start a new draft. A field of another form, or one typed into
  after the submit, is sent as usual.
  Known limits: an ordered store keeps marks for at most 16 sources per
  field, so once a field has had edits from 16 other pages since page A's
  newer edit, A's mark may be gone and a late older edit from A is again
  taken in arrival order. With a draft store that implements only
  `FormCollabDraftStoreInterface`, a value sent as the page is hidden can
  still arrive before an older edit that was in flight, and a page restored
  from the back/forward cache can retry an older edit after the newer value
  went out with `keepalive`; an
  edit one participant sent before another participant's save can still
  arrive after that save and open a new draft holding the older value (only
  a server check of the save that ended the draft would refuse it); a
  refused edit (4xx, for example an expired session) is not sent again, as
  before.
- A field another participant holds (FormLock, FieldLock) is in the form the
  app posts. It is `disabled`, a browser leaves disabled controls out, and a
  save made meanwhile stored the field empty. On the form's `submit` the
  runtime enables the fields it disabled itself while the browser reads the
  form, and disables them again right after; an app that enabled the inputs in
  its own submit listener can drop that. A control the page disabled itself is
  left alone, also when a lock is released (it used to be enabled).
  Not covered: `form.submit()` and a `new FormData(form)` built outside a
  submit listener, neither of which fires `submit`.

## 2026.11.19.1455 — 2026-11-19

### Changed
- A custom `FormCollabDraftStoreInterface` needs `discard()` and the new last
  parameter of `apply()`, `?string $expectedEpoch` (the write is refused when
  the row it would change belongs to another draft), and a custom
  `FormPresenceStoreInterface` needs `lastSeenAt()`.
- An Optimistic save (`form.save`) names the draft it was based on (`epoch`);
  one that does not, from a tab opened before the upgrade, is refused with
  `collab_client_outdated` ("This page is out of date. Reload to continue.").
- A handler's `UiEventError::$details` are sent to the browser with the error
  (`details` in the response body).

### Fixed
- A collaborative form's shared draft now ends. After the record's save commits,
  call `FormCollaborationDrafts::discardForRecord($formKey, $recordId, $values)`
  with the stored value of every managed field: open editors are re-based on
  them (without values they keep their inputs and the page gets the
  `semitexa:collab:reset` event). A draft nobody wrote to or
  was present in for 30 minutes (`PLATFORM_UI_COLLAB_DRAFT_IDLE_MINUTES`,
  0 = never, at most a day) is dropped on the next read. Before, an unsaved edit
  from days ago was written into the next editor's inputs.
- Presence chips and "Locked by …" show a name instead of the user id: the
  app's optional `FormCollaboratorLabelResolverInterface`, else the user's
  `getDisplayName()` / `getName()`, else the id.

## 2026.10.08.0620 — 2026-10-08

### Changed
- Component events are `#[UiOn]` methods answered with one effect vocabulary;
  re-renders are server-side morphs. Upgrade guide: docs `migration/one-component-model`.
- `/__ui/event`, `/__ui/dispatch` and `/__ui/form-doc` are gone: feeds are
  subscribed through HUG by route name, frames arrive on KISS, feeds are GET-only.
- The page's KISS session meta is put into `<head>` once by islands and grids;
  a hand-written `ui_page_sse_session_meta()` is no longer needed.
- A handler redirect to anything but a same-origin path is dropped with an error
  log; the rest of the answer goes through.

### Added
- Field types, validation rules, submit lifecycle, HUG uploads, form and display
  primitives, full Lucide set, app shell, dashboards, command palette, grid
  actions, AI UI trees + MCP.
- UI Workbench at `GET /__ui/workbench` (dev, or `PLATFORM_UI_WORKBENCH=1`): every
  catalog entry's contract examples rendered by the real runtime, with copyable Twig.
- `platform.input` takes `label`, rendered as its `aria-label`.
