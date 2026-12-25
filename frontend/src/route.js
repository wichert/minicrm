/* Opening, switching and closing threads without loading the page again.

   The address bar always says what is on screen: /threads?<filters> for the list and
   /threads/{id}?<filters> for a thread. Opening a thread from the list adds a history entry
   and switching to another one replaces it, so Back always closes the thread. The forms of
   the open thread are sent from here too, and their answer takes the place of the thread.
   On a phone the open reply has an entry of its own; see reply.js.
   Without JavaScript, or on a page without a list, the same links and forms load a page. */

import { dismissDialogs, errorText, showNotice, showSessionExpired } from "./chrome.js";
import { refreshList, replaceList } from "./inbox-refresh.js";
import { draftWasSaved, leavePanel, mountPanel, unmountPanel, updatePanel } from "./panel.js";
import { neighbours, neighbourURL, resetPosition, updatePosition } from "./position.js";
import { followReply, leaveReplyEntry, restoreReplyEntry } from "./reply.js";
import { clearSelection, resultsContainer } from "./selection.js";
import { isPhone, isTypingOutside, markCurrentRow, rowLink, sideBySide, threadPanel, threadRow, workspace } from "./workspace.js";

const FILTERS = ["status", "assignee", "account", "q", "sort", "before", "id"];

// The filters in a query string, without the ones that say nothing.
export function listQuery(search) {
  const all = new URLSearchParams(search);
  const kept = new URLSearchParams();
  FILTERS.forEach((name) => {
    const value = all.get(name);
    if (value && !(name === "sort" && value === "newest")) {
      kept.append(name, value);
    }
  });
  return kept.size === 0 ? "" : `?${kept}`;
}

export function parseRoute({ pathname, search }) {
  const thread = /^\/threads\/([0-9a-f-]{36})$/i.exec(pathname);
  return { id: thread ? thread[1].toLowerCase() : null, query: listQuery(search) };
}

export const routeURL = ({ id, query }) => (id ? `/threads/${id}` : "/threads") + query;

let current = { id: null, query: "" }; // What is on screen.
let target = null; // Where a running go() leads to.
let turn = 0; // Only the last of several quick requests may change the page.
let openings = 0; // The same for requests that still wait for the browser to go back.
let request = null;
let submission = null; // A form that is being sent. Leaving the thread waits for the answer.
let frozen = null; // The panel while its content must not change, and what had the focus.
let flashShownAt = -Infinity;
let listScroll = 0; // Of the page, while a thread covers the list.
let moving = null; // The last movement of a thread over the list.

const samePlace = (a, b) => a.id === b.id && a.query === b.query;

async function fetchPanel(url) {
  request = new AbortController();
  const response = await window.fetch(url, {
    credentials: "same-origin",
    headers: { "HX-Request": "true" },
    signal: request.signal,
  });
  return readPanel(response);
}

// The answer is an open thread or an error in its place; anything else is a failure.
export async function readPanel(response) {
  if (response.status === 401) {
    return { expired: true };
  }
  const page = new DOMParser().parseFromString(await response.text(), "text/html");
  const panel = page.getElementById("thread-panel");
  if (!panel) {
    throw new Error(`no panel in response with status ${response.status}`);
  }
  return {
    panel,
    title: page.title,
    flash: page.getElementById("flash-region"),
    error: response.ok ? "" : errorText(page),
  };
}

// Runs change() and keeps the row where it was on screen, or brings it into view.
function keepInPlace(row, change) {
  const scroller = document.querySelector("[data-list-scroll]");
  const top = () => row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  const before = row && sideBySide() ? top() : null;
  change();
  if (row && sideBySide()) {
    if (before !== null) {
      scroller.scrollTop += top() - before;
    }
    row.scrollIntoView({ block: "nearest" });
  }
}

function setView(view) {
  workspace().dataset.view = view;
}

function setBusy(busy) {
  const panel = threadPanel();
  if (busy) {
    panel.setAttribute("aria-busy", "true");
  } else {
    panel.removeAttribute("aria-busy");
  }
}

// A thread that opens right after an action must not take away what the action said.
function showFlash(flash) {
  const recent = performance.now() - flashShownAt < 3000;
  if (!flash || (recent && !flash.firstElementChild)) {
    return;
  }
  flashShownAt = flash.firstElementChild ? performance.now() : -Infinity;
  document.getElementById("flash-region").replaceWith(document.adoptNode(flash));
}

// Shows where the thread came from. Going from one thread to another does not move.
function slideIn(panel) {
  if (sideBySide() && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    panel.animate?.([{ transform: "translateX(32px)" }, { transform: "none" }], { duration: 160, easing: "ease-out" });
  }
}

// Returns a function that finds the control that has the focus now in another panel.
function rememberFocus(panel) {
  const active = document.activeElement;
  if (!active || !panel.contains(active)) {
    return () => null;
  }
  const button = ["data-next-thread", "data-previous-thread", "data-open-thread-menu"].find((name) => active.hasAttribute(name));
  const { id } = active;
  return (next) => (button ? next.querySelector(`[${button}]`) : (id && document.getElementById(id)) || null);
}

/* While the server works on the open thread, its answer will replace what is on screen.
   Text that is typed in the meantime would be lost, so nothing can be typed. A second
   request can take over from the first; then only the second one ends it, with thaw(). */
function freeze() {
  const panel = threadPanel();
  frozen = {
    panel,
    active: frozen?.active || document.activeElement,
    findFocus: frozen?.findFocus || rememberFocus(panel),
  };
  panel.inert = true;
  return frozen;
}

function thaw(mine) {
  if (!frozen || frozen !== mine) {
    return;
  }
  const { panel, active } = frozen;
  frozen = null;
  panel.inert = false;
  if (panel.contains(active) && !isTypingOutside(panel)) {
    active.focus({ preventScroll: true });
  }
}

const isShown = (element) => Boolean(element) && (element.checkVisibility?.({ visibilityProperty: true }) ?? true);

export function showPanel({ panel, title, flash }, { sent = false, listTop = window.scrollY } = {}) {
  const old = threadPanel();
  const same = Boolean(panel.dataset.threadId) && old.dataset.threadId === panel.dataset.threadId;
  const findFocus = frozen?.findFocus || rememberFocus(old);
  frozen = null;
  old.inert = false;
  setBusy(false);
  const opening = workspace().dataset.view === "list";
  if (opening) {
    listScroll = listTop;
    clearSelection();
  }
  unmountPanel();
  if (same) {
    updatePanel(old, panel, { keepReplyOpen: !sent });
    markCurrentRow();
  } else {
    dismissDialogs(); // A question about the thread that makes way.
    keepInPlace(threadRow(panel.dataset.threadId), () => {
      old.replaceWith(document.adoptNode(panel));
      setView("thread");
      markCurrentRow();
    });
    if (!sideBySide()) {
      window.scrollTo(0, 0);
    }
    document.querySelectorAll("[data-last-open]").forEach((row) => row.removeAttribute("data-last-open"));
  }
  showFlash(flash);
  document.title = title;
  const shown = threadPanel();
  if (opening) {
    slideIn(shown);
  }
  mountPanel(shown);
  updatePosition();
  if (sent) {
    const showMessage = () =>
      Array.from(shown.querySelectorAll("details.message")).pop()?.scrollIntoView({ block: "nearest" });
    showMessage();
    // The browser restores the scroll position that belongs to the entry of the thread.
    leaveReplyEntry()?.then(() => window.requestAnimationFrame(showMessage));
  }
  if ((same && shown.contains(document.activeElement)) || isTypingOutside(shown)) {
    return; // The part with the focus did not change.
  }
  // Next to the list only the messages scroll, and the keys for that work where the focus is.
  const messages = sideBySide() && shown.querySelector("[data-thread-scroll]");
  // An open reply can cover the rest of the thread.
  const place = [
    findFocus(shown),
    shown.querySelector("[data-reply-open] .form-errors"),
    messages,
    shown.querySelector("[data-thread-heading], h1"),
    shown.querySelector("[data-reply-open] [data-close-reply]"),
  ].find(isShown);
  if (place?.matches("h1, .form-errors")) {
    place.tabIndex = -1;
  }
  place?.focus({ preventScroll: true });
}

function showList() {
  const id = threadPanel().dataset.threadId;
  const row = threadRow(id);
  unmountPanel();
  keepInPlace(row, () => {
    const empty = threadPanel().cloneNode(false);
    empty.removeAttribute("data-thread-id");
    empty.removeAttribute("aria-busy");
    empty.inert = false;
    threadPanel().replaceWith(empty);
    setView("list");
    markCurrentRow();
  });
  document.title = workspace().dataset.listTitle;
  if (!sideBySide()) {
    const top = listScroll;
    const scroll = () => {
      window.scrollTo(0, top);
      row?.scrollIntoView({ block: "nearest" });
    };
    scroll();
    // The browser puts its own idea of the scroll position back after popstate.
    window.requestAnimationFrame(scroll);
  }
  listScroll = 0;
  row?.setAttribute("data-last-open", "");
  if (isTypingOutside(threadPanel())) {
    return;
  }
  (row ? rowLink(row) : document.getElementById("main-content"))?.focus({ preventScroll: true });
}

// Shows the filters of the list in the form. Text in the search field that was not
// submitted yet stays, unless the operator went back to another list.
function setFilterFields(query, { search = true } = {}) {
  const values = new URLSearchParams(query);
  Array.from(document.getElementById("inbox-filters")?.elements || []).forEach((field) => {
    if (!field.name) {
      return;
    }
    const value = values.get(field.name) || "";
    if (field.tagName === "SELECT") {
      field.value = value;
      if (field.selectedIndex < 0) {
        field.selectedIndex = 0;
      }
    } else if (search || field.type === "hidden") {
      field.value = value;
      field.defaultValue = value;
    }
  });
}

function loadList(query) {
  setFilterFields(query);
  listScroll = 0;
  replaceList(`/threads${query}`);
}

// Puts the address of what is on screen back, when the browser already changed it.
function restoreAddress() {
  const address = parseRoute(window.location);
  if (samePlace(address, current)) {
    return;
  }
  if (current.id && !address.id) {
    window.history.pushState({ openedFromList: true }, "", routeURL(current));
  } else {
    window.history.replaceState(window.history.state, "", routeURL(current));
  }
}

// Stops a thread that is being opened or closed.
function cancel() {
  turn++;
  request?.abort();
  if (target) {
    target = null;
    setBusy(false);
    markCurrentRow();
  }
}

/* On a phone a thread slides in over the list, and out again. phone.css has the movement.
   Without this feature of the browser, the page just changes. */
async function animate(motion, change) {
  if (!motion || !isPhone() || !document.startViewTransition || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  const page = document.documentElement;
  page.dataset.motion = motion;
  const transition = document.startViewTransition(change);
  moving = transition;
  transition.ready.catch(() => {}); // Skipped, for example because the tab is hidden.
  const clean = () => {
    if (moving === transition) {
      delete page.dataset.motion; // Otherwise it belongs to a movement that started later.
    }
  };
  transition.finished.then(clean, clean);
  await transition.updateCallbackDone;
}

/* Shows the thread or the list that `next` stands for. commit() updates the browser's
   history, once it is certain that the page changes. Without it, the browser already did.
   Resolves to false when the page did not change. */
async function go(next, commit = () => {}, { still = false, listTop } = {}) {
  cancel();
  const mine = turn;
  let page = null;
  const stay = () => {
    if (mine === turn) {
      cancel();
      restoreAddress();
    }
    return false;
  };
  target = next;
  const { query } = current;
  await submission;
  if (mine !== turn) {
    return false;
  }
  const reload = next.id !== null && next.id === current.id;
  const mineFrozen = reload ? freeze() : null;
  try {
    if (reload && !(await leavePanel())) {
      return stay();
    }
    if (next.id && mine === turn) {
      markCurrentRow(next.id);
      setBusy(true);
      try {
        page = await fetchPanel(routeURL(next));
      } catch (error) {
        if (error.name !== "AbortError") {
          showNotice({ kind: "error", message: "The thread could not be opened. Check your connection and try again." });
        }
      }
      if (page?.expired) {
        showSessionExpired();
        page = null;
      }
      if (!page) {
        return stay();
      }
    }
    if (mine !== turn || (!reload && !(await leavePanel()))) {
      return stay();
    }
    if (mine !== turn) {
      return false;
    }
    const saved = draftWasSaved();
    let queryChanged = false;
    const opening = !current.id && next.id;
    const closing = current.id && !next.id;
    let changed = false;
    await animate(!still && ((opening && "open") || (closing && "close")), () => {
      if (mine !== turn) {
        return;
      }
      changed = true;
      if (current.query !== query) {
        next.query = current.query; // Filters that were chosen in the meantime.
      }
      queryChanged = next.query !== current.query;
      commit();
      target = null;
      current = next;
      if (page) {
        showPanel(page, { listTop });
      } else {
        showList();
      }
    });
    if (!changed) {
      return false;
    }
    restoreAddress();
    if (queryChanged) {
      loadList(next.query);
    } else if (saved) {
      refreshList({ force: true });
    }
    return true;
  } finally {
    thaw(mineFrozen);
  }
}

export async function openThread(href) {
  const next = parseRoute(new URL(href, window.location.href));
  const asked = ++openings;
  // The entry of the open reply would otherwise stay behind, with the thread before this one.
  const leaving = leaveReplyEntry();
  if (leaving) {
    await leaving;
    if (asked !== openings) {
      return false;
    }
  }
  return go(next, () => {
    // After Back was pressed the address is already that of the list, also when the thread
    // is still there because its draft is being saved.
    if (parseRoute(window.location).id) {
      window.history.replaceState(window.history.state, "", routeURL(next));
    } else {
      window.history.pushState({ openedFromList: true }, "", routeURL(next));
    }
  });
}

export async function closeThread() {
  const asked = ++openings;
  const leaving = leaveReplyEntry();
  if (leaving) {
    await leaving;
    if (asked !== openings) {
      return;
    }
  }
  if (window.history.state?.openedFromList) {
    window.history.back(); // onPopState does the rest.
    return;
  }
  const next = { id: null, query: current.query };
  go(next, () => window.history.replaceState(null, "", routeURL(next)));
}

// Loads the open thread again, for example after pulling down on a phone.
export const reloadThread = () => go({ ...current });

export const threadIsOpen = () => current.id !== null;

// Sends a form of the open thread and shows the answer in its place.
async function send(form) {
  cancel();
  const reply = form.matches("[data-draft-url]");
  let mineFrozen = null;
  const stay = (message) => {
    cancel(); // A problem has to be read, also by someone who was already leaving.
    setBusy(false);
    thaw(mineFrozen);
    restoreAddress();
    if (message) {
      showNotice({ kind: "error", message });
    }
    if (reply) {
      form.dispatchEvent(new Event("submitfailed"));
    } else {
      form.reset(); // An assignee that was not saved must not look saved.
    }
  };
  const body = new FormData(form);
  mineFrozen = freeze();
  if (!reply && !(await leavePanel())) {
    return stay();
  }
  if (form.hasAttribute("data-advance")) {
    const { next, previous } = neighbours();
    body.set("next_thread_id", (next || previous)?.dataset.threadRow || "");
  }
  setBusy(true);
  let page;
  let status;
  try {
    const response = await window.fetch(form.getAttribute("action"), {
      method: "POST",
      credentials: "same-origin",
      headers: { "HX-Request": "true" },
      body: form.enctype === "multipart/form-data" ? body : new URLSearchParams(body),
    });
    status = response.status;
    page = await readPanel(response);
  } catch {
    refreshList({ force: true });
    return stay("There was no answer, so this may not have been saved. Check your connection and the thread before you try again.");
  }
  if (page.expired) {
    stay();
    showSessionExpired();
    return;
  }
  const id = page.panel.dataset.threadId;
  // When the thread is gone it can make way, but not together with a reply that was not sent.
  if (page.error && !id && (reply || status !== 404)) {
    return stay(page.error);
  }
  if (status < 400) {
    refreshList({ force: true });
  } else {
    cancel();
  }
  if (!id && status < 400) {
    showFlash(page.flash);
    unmountPanel(); // The thread was handled, so there is no draft left to save.
    thaw(mineFrozen);
    if (!target) {
      closeThread();
    }
    return;
  }
  if (id) {
    current = { ...current, id };
  }
  if (!target) {
    restoreAddress();
  }
  showPanel(page, { sent: reply && status < 400 });
}

export function submitForm(form) {
  if (!submission) {
    submission = send(form).finally(() => {
      submission = null;
    });
  }
  return submission;
}

function onPopState(event) {
  // Whatever a dialog asked was about the page that is going away. On a phone it covers the
  // page, so there Back only closes the dialog.
  if (dismissDialogs() && isPhone()) {
    if (!current.id && !samePlace(parseRoute(window.location), current)) {
      window.history.pushState(null, "", routeURL(current)); // Keeps the list before this one.
    } else {
      restoreAddress();
    }
    restoreReplyEntry();
    return;
  }
  const next = parseRoute(window.location);
  if (current.id && (!next.id || next.id === current.id) && next.query !== current.query) {
    // Back to the list or from the reply, with the filters that were chosen in the meantime.
    next.query = current.query;
    window.history.replaceState(window.history.state, "", routeURL(next));
  }
  if (samePlace(next, current)) {
    cancel(); // Back again before anything happened, or only the #fragment changed.
    followReply();
    return;
  }
  if (!next.id && !current.id) {
    cancel();
    current = next;
    loadList(next.query);
    return;
  }
  const commit = () => {
    if (window.history.state?.reply) {
      // The entry of a reply, but the thread opens without it.
      window.history.replaceState({ ...window.history.state, reply: false }, "");
    }
  };
  // Safari already moved the page along with the finger. The browser is about to scroll to
  // where the thread was, so this is the last moment that tells where the list is.
  go(next, commit, { still: event.hasUAVisualTransition, listTop: window.scrollY });
}

// The filters that the list on screen was made with.
const shownQuery = () => listQuery(new URL(resultsContainer().getAttribute("hx-get"), window.location.href).search);

// Called after every change of the list, and when a new list could not be loaded. The
// filters of the list on screen belong in the address bar.
export function listChanged({ failed = false } = {}) {
  const query = shownQuery();
  if (failed) {
    // Choosing the same filter again would otherwise do nothing. A search can be sent again.
    setFilterFields(query, { search: query !== current.query });
  }
  if (query !== current.query) {
    current = { ...current, query };
    if (!failed) {
      setFilterFields(query, { search: false });
    }
    resetPosition();
    listScroll = 0;
    // While a thread is being opened or closed, go() brings the address up to date.
    if (target === null) {
      if (current.id) {
        window.history.replaceState(window.history.state, "", routeURL(current));
      } else {
        window.history.pushState(null, "", routeURL(current));
      }
    }
  }
  updatePosition();
}

export function setupRoute() {
  if (!workspace() || !resultsContainer() || !window.htmx) {
    return;
  }
  // The panel says which thread is open: the address can be that of a form.
  const id = threadPanel().dataset.threadId || null;
  current = { id, query: shownQuery() };
  // Back can be pressed before this script runs. Then the address is not that of the page.
  const address = parseRoute(window.location);
  const moved = address.id ? address.id !== id : window.location.pathname === "/threads" && !samePlace(address, current);
  if (id && !moved) {
    // A link without filters shows the list the operator looked at last.
    window.history.replaceState(window.history.state, "", routeURL(current));
  }
  updatePosition();
  followReply();
  document.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    const link = event.target.closest("a.thread-link, [data-close-thread], [data-next-thread], [data-previous-thread]");
    if (!link) {
      return;
    }
    event.preventDefault();
    if (link.matches("a.thread-link")) {
      openThread(link.href);
    } else if (link.matches("[data-close-thread]")) {
      closeThread();
    } else {
      const url = neighbourURL(link.matches("[data-next-thread]") ? 1 : -1, target?.id || current.id);
      if (url) {
        openThread(url);
      }
    }
  });
  document.addEventListener("submit", (event) => {
    const form = event.target;
    if (event.defaultPrevented || form.method !== "post" || !threadPanel()?.contains(form)) {
      return;
    }
    event.preventDefault();
    submitForm(form);
  });
  window.addEventListener("popstate", onPopState);
  if (moved) {
    onPopState({});
  }
}
