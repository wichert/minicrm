/* Opening, switching and closing threads without loading the page again.

   The address bar always says what is on screen: /threads?<filters> for the list and
   /threads/{id}?<filters> for a thread. Opening a thread from the list adds a history entry
   and switching to another one replaces it, so Back always closes the thread. Without
   JavaScript, or on a page without a list, the same links load a page. */

import { showNotice, showSessionExpired } from "./chrome.js";
import { refreshList } from "./inbox-refresh.js";
import { draftWasSaved, leavePanel, mountPanel, unmountPanel } from "./panel.js";
import { neighbourURL, updatePosition } from "./position.js";
import { clearSelection, resultsContainer } from "./selection.js";
import { markCurrentRow, rowLink, sideBySide, threadPanel, threadRow, workspace } from "./workspace.js";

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
let turn = 0; // Only the last of several quick requests may change the page.
let request = null;
let listScroll = 0; // Of the page, while a thread covers the list.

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
  return { panel, title: page.title, flash: page.getElementById("flash-region") };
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

export function showPanel({ panel, title, flash }) {
  const old = threadPanel();
  const fromList = workspace().dataset.view === "list";
  const focused = ["data-next-thread", "data-previous-thread"].find((name) => document.activeElement?.hasAttribute(name));
  if (fromList) {
    listScroll = window.scrollY;
    clearSelection();
  }
  unmountPanel();
  keepInPlace(threadRow(panel.dataset.threadId), () => {
    old.replaceWith(document.adoptNode(panel));
    setView("thread");
    markCurrentRow();
  });
  if (flash) {
    document.getElementById("flash-region").replaceWith(document.adoptNode(flash));
  }
  document.title = title;
  if (!sideBySide()) {
    window.scrollTo(0, 0);
  }
  document.querySelectorAll("[data-last-open]").forEach((row) => row.removeAttribute("data-last-open"));
  mountPanel(panel);
  updatePosition();
  // Focus moves out of the list: as long as it stays there, the list does not refresh.
  const target = (focused && panel.querySelector(`[${focused}]`)) || panel.querySelector("[data-thread-heading], h1");
  if (target && !target.hasAttribute("tabindex") && target.tagName === "H1") {
    target.tabIndex = -1;
  }
  target?.focus({ preventScroll: true });
}

function showList() {
  const id = threadPanel().dataset.threadId;
  const row = threadRow(id);
  unmountPanel();
  keepInPlace(row, () => {
    const empty = threadPanel().cloneNode(false);
    empty.removeAttribute("data-thread-id");
    empty.removeAttribute("aria-busy");
    threadPanel().replaceWith(empty);
    setView("list");
    markCurrentRow();
  });
  document.title = workspace().dataset.listTitle;
  if (!sideBySide()) {
    window.scrollTo(0, listScroll);
    row?.scrollIntoView({ block: "nearest" });
  }
  listScroll = 0;
  row?.setAttribute("data-last-open", "");
  (row ? rowLink(row) : document.getElementById("main-content"))?.focus({ preventScroll: true });
}

function setFilterFields(query) {
  const values = new URLSearchParams(query);
  document.querySelectorAll(".filter-inline [name]").forEach((field) => {
    const value = values.get(field.name) || "";
    if (field.tagName === "SELECT") {
      field.value = value;
      if (field.selectedIndex < 0) {
        field.selectedIndex = 0;
      }
    } else {
      field.value = value;
      field.defaultValue = value;
    }
  });
}

function loadList(query) {
  setFilterFields(query);
  window.htmx?.ajax("GET", `/threads${query}`, { target: "#inbox-results-region", swap: "outerHTML" });
}

/* Shows the thread or the list that `next` stands for. commit() updates the browser's
   history, once it is certain that the page changes. Resolves to false when it did not. */
async function go(next, commit) {
  const mine = ++turn;
  request?.abort();
  const reload = next.id !== null && next.id === current.id;
  let page = null;
  if (reload && !(await leavePanel())) {
    return false;
  }
  if (next.id) {
    markCurrentRow(next.id);
    threadPanel().setAttribute("aria-busy", "true");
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
  }
  const stay = () => {
    if (mine === turn) {
      threadPanel().removeAttribute("aria-busy");
      markCurrentRow();
    }
    return false;
  };
  if (mine !== turn || (next.id && !page)) {
    return stay();
  }
  if (!reload && !(await leavePanel())) {
    return stay();
  }
  if (mine !== turn) {
    return false;
  }
  const saved = draftWasSaved();
  commit();
  const queryChanged = next.query !== current.query;
  current = next;
  if (page) {
    showPanel(page);
  } else {
    showList();
  }
  if (queryChanged) {
    loadList(next.query);
  } else if (saved) {
    refreshList({ force: true });
  }
  return true;
}

export function openThread(href) {
  const next = parseRoute(new URL(href, window.location.href));
  return go(next, () => {
    if (current.id) {
      window.history.replaceState(window.history.state, "", routeURL(next));
    } else {
      window.history.pushState({ openedFromList: true }, "", routeURL(next));
    }
  });
}

export function closeThread() {
  if (window.history.state?.openedFromList) {
    window.history.back(); // onPopState does the rest.
    return;
  }
  const next = { id: null, query: current.query };
  go(next, () => window.history.replaceState(null, "", routeURL(next)));
}

// Loads the open thread again, for example after pulling down on a phone.
export const reloadThread = () => go({ ...current }, () => {});

export const threadIsOpen = () => current.id !== null;

async function onPopState() {
  const next = parseRoute(window.location);
  if (next.id === current.id && next.query === current.query) {
    return; // Only the #fragment changed.
  }
  if (current.id && !next.id) {
    // Back to the list, with the filters that were chosen while the thread was open.
    next.query = current.query;
    window.history.replaceState(window.history.state, "", routeURL(next));
  }
  if (!next.id && !current.id) {
    current = next;
    loadList(next.query);
    return;
  }
  const before = turn + 1;
  if (!(await go(next, () => {})) && turn === before) {
    // Back cannot be stopped, so put the address of what is still on screen back.
    if (current.id) {
      window.history.pushState({ openedFromList: true }, "", routeURL(current));
    } else {
      window.history.replaceState(null, "", routeURL(current));
    }
  }
}

// Called after every change of the list. New filters belong in the address bar.
export function listChanged() {
  const query = listQuery(new URL(resultsContainer().getAttribute("hx-get"), window.location.href).search);
  if (query !== current.query) {
    current = { ...current, query };
    if (current.id) {
      window.history.replaceState(window.history.state, "", routeURL(current));
    } else {
      window.history.pushState(null, "", routeURL(current));
    }
  }
  updatePosition();
}

export function setupRoute() {
  if (!workspace() || !resultsContainer() || !window.htmx) {
    return;
  }
  current = parseRoute(window.location);
  if (current.id) {
    // A link without filters shows the list the operator looked at last.
    current.query = listQuery(new URL(resultsContainer().getAttribute("hx-get"), window.location.href).search);
    window.history.replaceState(window.history.state, "", routeURL(current));
  }
  updatePosition();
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
      const url = neighbourURL(link.matches("[data-next-thread]") ? 1 : -1);
      if (url) {
        openThread(url);
      }
    }
  });
  window.addEventListener("popstate", onPopState);
}
