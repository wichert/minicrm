# Plan — One view for threads: list and thread side by side, with iPhone and Android looks

**Status:** Implemented on `feat/single-view`, one commit per step. [§13](#13-what-became-different) lists what became different.
**Date:** 2026-12-24
**Base:** `origin/main` (`bf833c8`, 1.7.0 plus fixes). Local `main` was five commits behind when this was written; the draft and attachment code changed in between.
**Mockups:** [canvas](https://claude.ai/artifact/UggJ17ngMq2QV8tonAwKpq) — page *Wide*, row A; page *Phone*, rows "Reworked, on an Android phone" and "Reworked, on an iPhone".
**Replaces:** the split view from [`ux-density-and-workflow.md`](./ux-density-and-workflow.md) §W4 and [`ux-split-pane-rows.md`](./ux-split-pane-rows.md).

---

## 1. What changes

| Width | Today | After |
|---|---|---|
| **≥ 1280px** | List page and split page are separate documents. The split page repeats the filters and has no close button. | One page. The list is full width; opening a thread narrows it and shows the thread beside it; closing widens it again. |
| **769–1279px** | List page or thread page | Same look. Opening and closing no longer reloads the page. |
| **≤ 768px** | Same as above, with a stacked layout | One panel at a time, new compact layout, with an iPhone or an Android look. |

Behaviour, at every width:

- **Open** a thread from the list, **switch** with the row, arrows or `j`/`k`, **close** with ×, `Esc` or browser Back.
- The clicked row stays where it is on screen while the list changes shape around it.
- Completing or marking as spam opens the next thread in the list. After the last one, the thread closes.
- Switching or closing never asks about unsent text, because the draft is saved first. It only asks when saving failed.
- `/threads` and `/threads/{id}?<filters>` stay real URLs that can be reloaded, bookmarked and used without JavaScript.

### Not in this plan

- Undo for complete or spam. The workflow has no `completed -> in_progress` transition, so the confirmation dialogs stay.
- Bulk actions and list row menus stay `POST` + redirect. They reload the list page, as today.
- Dark mode, and a redesign of Settings and Activity. On phones those pages only get the new header.

---

## 2. Decisions that change existing rules

[`docs/architecture.md`](../docs/architecture.md) §5 currently says htmx owns exactly two behaviours and that mutating actions are ordinary `POST` forms with a redirect. This plan changes both on purpose:

1. **htmx also swaps the thread panel**, for opening a thread and for the forms inside it. The forms keep `method` and `action`, so they still work without JavaScript.
2. **A small history module owns the address bar.** htmx's own history is switched off (see 3.2).

It stays server-rendered HTML: no client-side templates, no JSON for page data. CSP, CSRF protection, email sandboxing, the workflow state machine and account isolation are untouched.

---

## 3. PR 1 — Fix three existing bugs first

All three were reproduced in the running app on 2026-12-24. They are independent of the redesign, but it would make each of them worse.

### 3.1 Confirmation is lost after the list refreshes itself

`setupConfirmDialog` (`frontend/src/chrome.js`) binds to each `form[data-confirm]` once, at page load. The list replaces itself every 60 seconds, and the new forms have no listener. **Complete**, **Mark as spam** and the bulk buttons then submit immediately. Neither action can simply be undone.

- Replace the per-form listeners with one `submit` listener on `document`, in the capture phase, so it also runs before htmx sees the event.
- Test: replace the region, submit, expect the dialog. Cover a row form and the bulk form.

### 3.2 Customer data is left in the browser's storage

Filter selects use `hx-push-url="true"`. htmx then saves a copy of the page, with customer names, email addresses and message previews, to `localStorage` under `htmx-history-cache`. Logging out does not remove it. This contradicts the `Cache-Control: no-store` we send for the same page.

- Add `<meta name="htmx-config">` to `layout_header.html` with `historyCacheSize: 0`, `refreshOnHistoryMiss: true`, `allowEval: false` and `includeIndicatorStyles: false`. With size 0, htmx deletes the old copy the next time it would have saved one.
- `refreshOnHistoryMiss` reloads the page on Back. Without it, htmx replaces the page content itself and our setup code does not run again, so the list would look right but its buttons would not work fully.
- Also remove the key on page load in `app.js`, so existing copies disappear without a filter change.
- `allowEval: false` makes the documentation true: it says that is htmx's default, but the vendored version defaults to `true`. `includeIndicatorStyles: false` removes the CSP error htmx causes on every page load.

### 3.3 Back can return a fragment instead of a page

When htmx restores a page it does not have, it sends `HX-Request: true` **and** `HX-History-Restore-Request: true`. `HandleListThreads` only checks the first and answers with the list fragment. The reload in 3.2 avoids that request, but the server should not depend on a browser setting to send the right page.

- Add `wantsFragment(r)`: true for `HX-Request` without `HX-History-Restore-Request`. Use it everywhere instead of checking the header directly.

**Commits:** `fix(inbox): keep asking for confirmation after a list refresh`, `fix(security): stop storing thread lists in the browser`.

---

## 4. PR 2 — One list, one page template

No new behaviour. This removes the second copy of the list so there is only one to change shape.

### Server

- `workspace_body.html` replaces `inbox_body.html` and the wrapper in `thread_detail.html`:

  ```html
  <div class="workspace" data-workspace data-view="list|thread">
    <section class="ws-list" aria-label="Threads">toolbar · filters · scroll area with the results region</section>
    <section class="ws-thread" id="thread-panel" aria-label="Thread" data-thread-id="…">…</section>
  </div>
  ```

- Move the thread markup to `thread_panel.html`, so the page and the fragment use the same definition, as the list already does with `inbox_results_region`.
- `/threads` renders `data-view="list"` with an empty panel. `/threads/{id}` renders `data-view="thread"` with both filled.
- `loadSplitPaneList` keeps its rules: the request's own filters win, otherwise the last queue from the session. It no longer rewrites URLs to `/threads/{id}/list`. The list region always polls `/threads?<filters>`. As a result, refreshing the list next to a thread is logged as a `thread_list` read, as it already is on the list page.
- `?nolist=1` and a failed list load still render the thread alone, with a link back to `/threads`.

### List rows

- Remove `PaneMode` and the `split-` id prefixes. Every row contains everything: checkbox, subject, snippet, customer, account, assignee, status, age and menu.
- CSS picks what to show from `data-view` and the width. The age is written once as `<span class="wait-word">Waiting </span>3d`, so narrow rows hide the word.
- Keep the `<table>`; `keys.js`, `rows.js` and `selection.js` look for `tr[data-row-href]`. Add explicit `role`s, because browsers drop table semantics when CSS changes `display`.
- The filter form appears once. Until PR 3, filters on a thread page keep `hx-push-url="false"`, otherwise the address bar would show the list while a thread is open.

### Styles

- At ≥ 1280px the workspace fills the window below the navbar, and the list and thread scroll separately. The list needs the same scroll container in both modes, otherwise the row cannot be held in place.
- Below 1280px the page itself keeps scrolling. Pull-to-refresh, tapping the status bar and Safari's shrinking toolbar depend on that.

**Commit:** `refactor(inbox): render the list and thread from one template`.

---

## 5. PR 3 — Open, switch and close without reloading

### Server

- `HandleViewThread` returns only the panel when `wantsFragment(r)`, plus an out-of-band flash message. It skips loading the list, which it does not need. Access checks and the `thread` audit entry stay exactly as they are.
- `handleUnauthenticated` returns `401` for htmx requests. Today they are redirected to the identity provider, which CSP blocks, so nothing visible happens. The client shows the existing "Your session has expired" notice with a sign-in link. It must not navigate by itself, because there may be unsent text on screen.
- `renderError` returns a panel-sized error for fragment requests. A `beforeSwap` listener allows swapping `4xx` answers only when the server marks them as a panel.
- Write the last queue to the session only when it changed. The session store saves the whole session at once, so a poll that overlaps with opening a thread could bring back a flash message that was already shown.

### History (`frontend/src/route.js`)

| Action | History | URL |
|---|---|---|
| Open a thread from the list | push | `/threads/{id}?<filters>` |
| Switch thread, or advance after completing | replace | `/threads/{id}?<filters>` |
| Close, when opened from the list | `history.back()` | `/threads?<filters>` |
| Close, when the thread was loaded directly | replace | `/threads?<filters>` |
| Change tab or filter in the list | push, as today | `/threads?<filters>` |
| Change tab or filter with a thread open | replace | `/threads/{id}?<filters>` |

So Back always means "close the thread", however many threads were read in between. All `hx-push-url` attributes become `false`.

### Panel lifecycle (`frontend/src/panel.js`)

Setup code runs once per page today. It now has to run for each thread **and clean up after itself**, because `draft.js`, `attachments.js`, `reply.js` and `frames.js` add listeners to `window` or `document`.

- `mountPanel(root, signal)` calls each setup function. They pass `signal` to `addEventListener`, and `AbortController.abort()` removes everything.
- `editor.js` is a separate bundle that starts on `DOMContentLoaded`. Let it also start on a `minicrm:mount` event. It must run before `draft.js`, as it does now, because it may correct the formatting field.
- Order when leaving a thread: save the draft → abort → swap → mount → move focus.
- If someone clicks quickly through several threads, only the last answer is shown (`hx-sync="this:replace"`).

### Saving before leaving

Add `flush()` to the draft saver. It resolves when the draft is saved, and waits for a save or upload that is already running.

- Nothing changed: continue immediately.
- Saved: continue, and refresh the list so the row shows **Draft**.
- Conflict, network error or a file that failed to upload: stay, and ask "Leave without saving?" in the existing dialog.
- Browser Back cannot be stopped. When saving fails there, put the thread's history entry back and ask.

### Keeping the row in place and moving focus

- Before the change, store the row's distance from the top of the scroll area. After it, set `scrollTop` so the distance is the same, then make sure the row is fully visible.
- On open, focus the thread's heading. If focus stayed in the list, `isPaused()` would stop the list from refreshing for as long as the thread is open.
- On close, focus the row's link and shade the row lightly.
- Below 1280px, store the page's scroll position on open and restore it on close.
- Opening a thread clears the bulk selection.

### Position in the list

"3 of 20" and the arrows are read from the rows on the page. With more pages it reads "3 of 100+". When the open thread is no longer in the list, for example after **Start working** in the *New* tab, show "Not in this list" and remember where it was, so Next still goes to the right row.

**Commit:** `feat(inbox): open threads next to the list`.

---

## 6. PR 4 — Actions, reply and keyboard inside the panel

### Forms

- Transition, assign, reopen & merge, reply and retry delivery get `hx-post` with the panel as target. After success the existing `303` redirect is followed by the browser with the same headers, so it returns the panel fragment without new handler code.
- Every successful action refreshes the list, also when `isPaused()` would normally hold it back.
- `[data-auto-submit]` calls `form.submit()`, which skips the submit event and therefore htmx. Change it to `requestSubmit()`.
- Reply errors (`413`, `422`) show the panel again with the text and selected recipients, as today.
- Reopen & merge ends on a different thread. After every swap, `route.js` takes the thread id from the panel.

### Next thread after completing

- The client sends `next_thread_id`: the row below the current one, otherwise the row above.
- After `completed` or `spam`, the server checks access to that thread with `loadAuthorizedThread` and redirects to it. If it is missing or not accessible, it returns an empty panel and the view closes.
- The message says what happened: "Thread marked as Completed; moves to Archive have been queued. Showing the next thread."

### Thread panel at ≥ 1280px

- **Fixed header:** arrows, position, assignee, **Mark as spam**, **Mark complete**, ×, then subject, status, waiting time, account and customer. New threads also get **Start working**.
- **Scrolling part:** reopen banner, previous conversations, messages, activity.
- **Fixed reply bar:** "Reply to …" or "Continue draft: …". Expanded it takes at most 60% of the height and scrolls by itself. It contains the recipients, editor, attachments, **Discard draft** and **Send reply**. **Save draft** only shows when automatic saving failed.
- **Mark as spam** is also offered for threads that are in progress. The workflow allows it and the list menu already has it, but the thread page does not.

### Keyboard

| Key | List only | Thread open |
|---|---|---|
| `j` / `k` | Move through rows | Next / previous thread |
| `Enter`, `o` | Open | — |
| `r` | — | Reply |
| `c` / `s` | Complete / spam the active row | Complete / spam the open thread |
| `x` | Select | — |
| `Esc` | Clear the active row | Close the menu, then the reply, then the thread |

Keys pressed while focus is inside an email are not seen by the page. That is a known limit of the sandboxed frame; do not loosen the sandbox for it.

**Commit:** `feat(thread): handle threads without leaving the list`.

---

## 7. PR 5 — Finishing the wide view

- **Divider:** drag, or arrow keys, between 320 and 560px. Double-click resets to 400px. The width is kept in `localStorage` and set through a CSS custom property, which our CSP allows from script.
- **Motion:** 200ms or less, on `transform` only, off with `prefers-reduced-motion`.
- **Clean-up:** remove `/threads/{id}/list`, `HandleThreadList`, `split-pane.js` and the `.split-*` styles. A tab that is still open on the old version gets a `404` from its poll and keeps working until it is reloaded.

**Commit:** `feat(inbox): resizable thread list`.

---

## 8. PR 6 — Phone layout, with the Android look

This is the base for both looks. Everything is inside `@media (max-width: 768px)`.

- **Header:** title, Search, Filter and Menu. The menu holds Select threads, Settings (admins) and Log out. Tabs sit below it.
- **Rows:** two lines — subject and age, then customer and preview. About ten fit, against 4½ now. The message count no longer takes a line of its own.
- **Search** takes over the header when opened.
- **Filters** open in a sheet. It is the same form element as on wide screens, positioned differently, so there is still one form. The list updates behind it and the button reads "Show 5 threads". Active filters show as one line above the list, with **Clear**.
- **Selecting:** press and hold, or Menu → Select threads. The existing `data-selection-mode` stays; the bulk bar moves to the bottom.
- **Thread:** back, position, arrows and More at the top; **Mark complete** and **Reply** at the bottom. Older messages are one line each, so the latest message starts on the first screen. **Start working**, **Assign to…** and **Mark as spam** are in More.
- **Reply:** full screen, with × and **Send** at the top, where the keyboard cannot cover them. It gets its own history entry, so Back closes the reply and not the page.
- **Opening a thread** uses the browser's View Transitions, where available. Otherwise it switches without animation.
- **Bug that goes away:** the empty band above the thread. `.thread-top-bar` also has the class `.thread-detail`, so it gets the space reserved for the Reply bar (`app.css`, "W5: Mobile thread detail").

Sheets make the rest of the page `inert`, move focus inside, and close with Back, `Esc` or a tap outside. Touch targets are at least 44px, and inputs at least 16px so iOS does not zoom in.

**Commit:** `feat(mobile): compact phone layout`.

---

## 9. PR 7 — iPhone look

### Choosing the look

- `views.PlatformFor(userAgent)` returns `ios` when the User-Agent contains `iPhone`, `iPad`, `iPod` or `Macintosh`, otherwise `android`. iPads and iPhones with "Request Desktop Website" report themselves as a Mac.
- Add `Platform` to the five page data types and write it as `<html data-platform="…">`. Only these two fixed values reach the page, never the User-Agent itself.
- This is safe because pages are sent with `no-store` and the service worker never caches them. It also avoids the wrong look flashing by first.
- The look only changes CSS, at ≤ 768px. A Mac with a normal window sees no difference.

### Styles

Put colours, radii, sizes and spacing in custom properties, with one block per platform. Only write separate rules where the shape differs:

| Part | Android | iPhone |
|---|---|---|
| Title | Dark 56px bar, 19px title | White, 34px title that becomes 17px and centred on scroll |
| Tabs | Underlined | Segmented control |
| More, Assign | Sheet from the bottom, ⋮ | Small menu next to the button, ••• |
| Filters | Sheet with stacked fields | Sheet with a grouped list, label left and value right |
| Confirmation | Sheet from the bottom | Centred alert |
| Reply | Full screen | Card with rounded top corners |
| Buttons, checkboxes | 9px corners, square | Capsules, round |
| Message after an action | Dark bar | Light capsule |

Both use the system font: San Francisco on iPhone and Roboto on Android. No web fonts, so `font-src` stays as it is.

### Title animation

- The header is `position: fixed` and the list has a constant top padding equal to the **large** header. If the header were in the normal flow, shrinking it would move the list while someone is scrolling.
- It becomes small above 48px of scroll and large again below 24px. The gap between the two values prevents flickering.
- Title and header height move together in 300ms. With reduced motion it switches at once.

### Swiping back

Because opening a thread adds a history entry, the iPhone's swipe from the edge works by itself. Safari already animates it, so skip our own animation when `event.hasUAVisualTransition` is true.

### Status bar and installed app

- `apple-mobile-web-app-status-bar-style` is `black-translucent`: white text, unreadable on a white header. Use `default` for `ios`.
- Add `<meta name="theme-color" media="(max-width: 768px)" content="#ffffff">` for `ios`, before the existing one. Without `media`, Safari on a Mac would also turn its toolbar white above our dark navbar.
- iOS may only read the status bar setting when the app is added to the home screen. **Test this on a real iPhone.** If so, mention in the release notes that the app has to be added again.

**Commit:** `feat(mobile): iPhone look on Apple devices`.

---

## 10. Tests

### Go

| File | Change |
|---|---|
| `web_split_detail_test.go` | Rewrite for the workspace: one filter form, one list, `data-view`, `?nolist=1`, filters from the session on a direct link |
| `web_htmx_test.go`, `web_test.go` | Panel fragment, history restore gets a full page, list polls the plain `/threads` URL |
| `web_bulk_bar_test.go`, `web_w7_test.go` | Adjust to the single row markup |
| `e2e/split_detail_e2e_test.go` | It asserts the old grid, `data-inert-pane` and `.split-layout` selectors; replace those checks |
| New | `next_thread_id`: valid, last thread, no account access, already completed. `401` for htmx. Platform for common User-Agents. Status bar and theme colour per platform |

Account isolation needs its own cases: a panel fragment for a thread in another account returns `404`, and so does advancing to one.

### Frontend (vitest)

- `route.test.js`: every line of the history table, including Forward and reloading in the middle.
- `panel.test.js`: opening ten threads leaves no listeners behind; the last click wins; mounting order.
- `draft.test.js`: `flush()` when clean, dirty, saving, uploading, in conflict and offline.
- `chrome.test.js`: confirmation after a swap.
- `keys.test.js`: the `Esc` order, and no shortcuts while typing.

### By hand

The repository has no browser tests, and this plan does not add them. Check each PR in a browser at 1440, 1280, 1024 and 390px, and PR 6 and 7 also in the iOS Simulator. On a real iPhone and Android phone: scrolling with the title, swiping back, the keyboard in the reply, pull-to-refresh and the installed app.

Every PR also passes `golangci-lint run ./...`, `go test -v -race ./...`, `npm test`, and has rebuilt bundles.

---

## 11. Documentation

- `docs/architecture.md` §5: the panel swap, the history module and `htmx-config` (PR 1, 3, 4).
- `docs/workflow-and-threading.md`: moving on to the next thread (PR 4).
- `docs/security.md`: no page copies in browser storage (PR 1).
- `docs/testing.md`: the new test files.
- `AGENTS.md`: no invariant changes.

---

## 12. Order and risk

PR 1 → 2 → 3 → 4 → 5, and 4 → 6 → 7. Each one can be released on its own. PR 5 and PR 6 do not depend on each other.

| Risk | What to do about it |
|---|---|
| **Losing unsent text** when switching threads | `flush()` before every swap, with tests for each failure. This is the part to review most carefully. |
| **Listeners that pile up** while going through a long queue | One `AbortSignal` per thread, and a test that counts them |
| **Two saves of the session at once** | Only write the queue when it changed |
| **Reading a thread by accident** when moving on automatically adds a `thread` audit entry | Accepted: the thread really was shown |
| **iOS behaviour that cannot be simulated** | Real device check before releasing PR 7 |

---

## 13. What became different

- **Threads are loaded with `fetch` in `route.js`, not through htmx.** Opening, saving, history and focus depend on each other, and htmx offered no single place to keep them in order. htmx still loads the list.
- **`/threads/{id}/list` and `split-pane.js` disappeared in steps 2 and 3**, because nothing used them any more.
- **The list gives way.** Its width is 320 to 560px, but a thread always keeps 800px, so in a narrower window the list can get smaller than the operator chose.
- **On a phone, the open reply has a history entry too.** Back then closes the reply before the thread. Back also closes a menu or sheet first.
- **Phone menus and sheets are modal `<dialog>` elements.** The browser keeps the focus inside and the page behind them inert, so there is no code for that.
- **Phones do not offer the switch between plain and formatted text**, which did not fit next to the other tools.
- **In Safari the filter sheet floats** above the toolbar, instead of touching the bottom edge. Safari gives the area behind its toolbar one color, and that did not match the sheet. In the installed app the sheet touches the edge, as in the mockup.
- **One fix came out of the simulator:** after every tap, pull-to-refresh moved the list for a moment, so that a tap on a button at the bottom went to the thread behind it.
