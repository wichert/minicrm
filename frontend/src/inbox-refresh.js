/* Inbox list freshness.

   The swap itself belongs to htmx: the results region carries
   hx-trigger="every 60s, refresh from:body" and hx-swap="outerHTML", and the
   server answers with the region plus out-of-band updates for the results count
   and the status tabs. This module owns only what htmx cannot know:

     - isPaused(): when a swap would destroy work in progress,
     - preserving a bulk selection across the swap,
     - the "Updated 3m ago" label.

   Why not a trigger filter such as every 60s [canRefresh()]: htmx compiles
   trigger filters with new Function, and the CSP is script-src 'self' with no
   unsafe-eval, so such a filter would be blocked. Gating in htmx:beforeRequest
   is eval-free and identical in effect. */

import { currentBulkForm, resultsContainer, rerenderSelection, setupBulkForm } from "./selection.js";
import { setupRowLinks, setupRowMenus } from "./rows.js";
import { replyIsOpen } from "./reply.js";
import { isPhone, markCurrentRow, rowLink, sideBySide, threadPanel, threadRow, threadRows, workspace } from "./workspace.js";
import { errorText, showNotice, showSessionExpired } from "./chrome.js";

export function hasPendingInlineEdit(doc = document) {
  const active = doc.activeElement;
  // The open thread is not part of the list: writing a reply does not stop its refresh.
  if (!active || threadPanel(doc)?.contains(active)) {
    return false;
  }
  const tag = active.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    const type = (active.getAttribute("type") || "text").toLowerCase();
    if (type === "checkbox" || type === "radio" || type === "submit") {
      return false;
    }
    return String(active.value) !== String(active.defaultValue || "");
  }
  return Boolean(active.isContentEditable);
}

/* A swap must never destroy work in progress. Pause while the tab is hidden,
   text is selected, a row menu or a dialog is open, threads are being selected, a control in the results region has the focus, or an inline edit is dirty. The
   link of a row is not work in progress: it gets the focus back after the swap. */
export function isPaused(doc = document, win = window) {
  if (doc.visibilityState === "hidden") {
    return true;
  }
  const selection = win.getSelection && win.getSelection();
  if (selection && String(selection) && !threadPanel(doc)?.contains(selection.anchorNode)) {
    return true;
  }
  if (doc.querySelector("details[data-row-menu][open]")) {
    return true;
  }
  if (doc.querySelector("dialog[open]")) {
    return true;
  }
  if (doc.querySelector("[data-select-thread]:checked") || (isPhone() && doc.querySelector("[data-selection-mode]"))) {
    return true;
  }
  const results = resultsContainer();
  // Never yank the DOM out from under a focused row action or menu trigger.
  if (results && results.contains(doc.activeElement) && !doc.activeElement.matches("a.thread-link")) {
    return true;
  }
  return hasPendingInlineEdit(doc);
}

export function checkedThreadIDs(doc = document) {
  return Array.from(doc.querySelectorAll("[data-select-thread]:checked")).map((check) => check.value);
}

export function formatAgo(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 45) {
    return "Updated just now";
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return "Updated " + minutes + "m ago";
  }
  const hours = Math.round(minutes / 60);
  return "Updated " + hours + "h ago";
}

// Why the region itself asks for a list: "poll" waits for a good moment, "refresh" does not,
// and "new" is another list.
let reason = "poll";
let loading = 0; // Requests for the list that are running.
let again = false;

/* Loads the list again, unless that would destroy work in progress. After an action the
   list is known to be out of date, so then force skips that check. An answer that is still
   on its way may be from before the action, so then the list loads once more after it. */
export function refreshList({ force = false } = {}) {
  const region = resultsContainer();
  if (!region || !window.htmx || (!force && isPaused())) {
    return false;
  }
  if (force && loading > 0) {
    again = true;
    return true;
  }
  reason = force ? "refresh" : "poll";
  window.htmx.trigger(region, "refresh");
  reason = "poll";
  return true;
}

/* Loads another list, for example after Back. It takes the place of any request that is
   running: those belong to the filters that are no longer wanted. */
export function replaceList(url) {
  const region = resultsContainer();
  if (!region || !window.htmx) {
    return;
  }
  again = false;
  window.htmx.trigger(region, "htmx:abort");
  reason = "new";
  window.htmx.ajax("GET", url, { source: region, target: region, swap: "outerHTML" });
  reason = "poll";
}

// The thread whose row holds the element.
const threadOf = (element) => element?.closest("[data-thread-row]")?.dataset.threadRow;

// A tab, filter, search or page starts at the top. A refresh stays where it is.
function scrollToTop() {
  document.querySelector("[data-list-scroll]").scrollTop = 0;
  if (!sideBySide() && workspace().dataset.view === "list") {
    window.scrollTo(0, 0);
  }
}

export function setupInboxAutoRefresh(onChange = () => {}) {
  const results = resultsContainer();
  const statusEl = document.querySelector("[data-refresh-status]");
  const refreshLink = document.querySelector("[data-refresh-link]");
  const refresh = { trigger: null, repaint: null };
  if (!results) {
    return refresh;
  }
  let lastLoadedAt = Date.now();
  let selectionMode = null;
  let pendingSelection = null;
  let tabHadFocus = false;
  let listHadFocus = false;
  let focusedThread = null;
  let lastOpen = null;
  let newList = false; // The operator asked for another list, instead of a refresh.
  let afterAction = false; // Something was done, which can move a thread in the list.

  function paintStatus() {
    if (!statusEl) {
      return;
    }
    statusEl.textContent = formatAgo(Date.now() - lastLoadedAt);
  }

  /* Preserving the selection across the swap is mandatory even though isPaused()
     normally prevents a swap while rows are checked. htmx replaces the region
     wholesale, so re-apply the checked ids that still exist afterwards, keep
     selection mode, then recount the bulk bar. */
  function restoreSelection() {
    const region = resultsContainer();
    if (!region) {
      return;
    }
    const selected = pendingSelection;
    pendingSelection = null;
    if (selected && selected.length) {
      const wanted = new Set(selected);
      region.querySelectorAll("[data-select-thread]").forEach((check) => {
        if (wanted.has(check.value)) {
          check.checked = true;
        }
      });
    }
    setupRowLinks(region);
    setupRowMenus(region);
    setupBulkForm(region);
    // Another list can have none of the threads that were selected; then selecting is over.
    if (selectionMode && currentBulkForm() && (!newList || region.querySelector("[data-select-thread]:checked"))) {
      region.setAttribute("data-selection-mode", selectionMode);
    }
    markCurrentRow();
    threadRow(lastOpen)?.setAttribute("data-last-open", "");
    if (newList) {
      scrollToTop();
    } else if (afterAction && sideBySide()) {
      threadRow(threadPanel()?.dataset.threadId)?.scrollIntoView({ block: "nearest" });
    }
    if (listHadFocus && !document.activeElement?.matches("a, button, input, select, textarea, [contenteditable]")) {
      // Never another row than before: a shortcut would then act on the wrong thread.
      const row = newList ? threadRows()[0] : threadRow(focusedThread);
      (row ? rowLink(row) : document.getElementById("main-content"))?.focus({ preventScroll: true });
    }
    rerenderSelection();
    onChange();
  }

  refresh.trigger = refreshList;
  refresh.repaint = paintStatus;

  if (window.htmx) {
    // htmx has no way to know that a swap would destroy work in progress, so the
    // gate lives here. preventDefault() on the event cancels the request, which
    // is exactly the semantics a trigger filter would have had.
    document.body.addEventListener("htmx:beforeRequest", (event) => {
      const detail = event.detail;
      const elt = detail && detail.elt;
      const region = resultsContainer();
      if (!region || !elt) {
        return;
      }
      const target = detail.target;
      if (
        target !== region && elt !== region
      ) {
        return;
      }
      // Choosing a tab in the More popover intentionally swaps the list; close
      // that menu first so the general open-menu pause does not cancel it.
      if (elt.matches(".tab-more-item")) {
        const menu = elt.closest("details[data-row-menu]");
        if (menu) {
          menu.open = false;
        }
      }
      // Only a refresh in the background waits. Whoever changes a filter, a tab or the
      // page wants the list to change.
      if (elt === region ? reason === "poll" && isPaused() : document.querySelector("dialog[open]:not([data-filter-sheet])")) {
        event.preventDefault();
        return;
      }
      // Capture the selection and selection mode before the region is replaced:
      // htmx swaps the element's subtree wholesale, so this is the only chance.
      pendingSelection = checkedThreadIDs();
      selectionMode = region.getAttribute("data-selection-mode");
      newList = elt !== region || reason === "new";
      afterAction = reason === "refresh";
      tabHadFocus = Boolean(document.activeElement?.closest("#inbox-tabs"));
    });
    // As late as possible, because the focus can move while the list loads.
    document.body.addEventListener("htmx:beforeSwap", (event) => {
      const region = resultsContainer();
      if (event.detail.target !== region) {
        return;
      }
      listHadFocus = region.contains(document.activeElement);
      focusedThread = threadOf(document.activeElement);
      lastOpen = threadOf(region.querySelector("[data-last-open]"));
    });
    const isList = (event) => event.detail.target?.matches?.("[data-inbox-results]");
    document.body.addEventListener("htmx:beforeSend", (event) => {
      loading += isList(event) ? 1 : 0;
    });
    document.body.addEventListener("htmx:afterRequest", (event) => {
      loading = Math.max(0, loading - (isList(event) ? 1 : 0));
      if (again && loading === 0) {
        again = false;
        setTimeout(() => refreshList({ force: true }), 0); // htmx finishes this request first.
      }
    });
    const failed = (event) => {
      if (event.detail.target !== resultsContainer()) {
        return;
      }
      if (event.detail.xhr?.status === 401) {
        showSessionExpired();
      } else if (newList) {
        const answer = new DOMParser().parseFromString(event.detail.xhr?.responseText || "", "text/html");
        const message = errorText(answer) || "The list could not be loaded. Check your connection and try again.";
        showNotice({ kind: "error", message });
      }
    };
    document.body.addEventListener("htmx:responseError", failed);
    document.body.addEventListener("htmx:sendError", failed);
    // detail.target is the old region, which is no longer on the page. The event itself
    // comes from every element that was put in, so also from the new region.
    document.body.addEventListener("htmx:afterSwap", (event) => {
      if (event.target !== resultsContainer()) {
        return;
      }
      lastLoadedAt = Date.now();
      paintStatus();
      restoreSelection();
    });
    // The tabs are replaced after the list, and their focus would be lost.
    document.body.addEventListener("htmx:afterSettle", () => {
      if (tabHadFocus && document.activeElement === document.body) {
        tabHadFocus = false;
        document.querySelector("#inbox-tabs > .tab[aria-current], #inbox-tabs [data-active-more] > summary")?.focus();
      }
    });
  }

  if (refreshLink) {
    refreshLink.addEventListener("click", (event) => {
      if (!window.htmx) {
        return; // no hypermedia layer: let the anchor navigate
      }
      event.preventDefault();
      refreshList();
    });
  }
  setupSearch();
  // htmx takes every click on these links, also one that asks for a new browser tab.
  document.addEventListener(
    "click",
    (event) => {
      if ((event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) && event.target.closest("a[hx-get]")) {
        event.stopPropagation();
      }
    },
    true
  );

  paintStatus();
  // The 60s poll itself is htmx's (hx-trigger="every 60s" in the markup); this
  // only keeps the age label ticking.
  window.setInterval(paintStatus, 30000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      paintStatus();
    }
  });
  // A restored back/forward cache entry revalidates the list once.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      refreshList();
    }
  });
  return refresh;
}

// The search field keeps what was typed, so tell what was searched for from what is new.
function setupSearch() {
  const form = document.getElementById("inbox-filters");
  const field = form?.querySelector("input[type=search]");
  if (!field || !window.htmx) {
    return;
  }
  form.addEventListener("submit", () => {
    field.defaultValue = field.value;
    if (window.matchMedia?.("(pointer: coarse)").matches) {
      field.blur(); // Puts the on-screen keyboard away.
    }
  });
  form.querySelector("[data-clear-search]")?.addEventListener("click", (event) => {
    event.preventDefault();
    field.value = "";
    form.requestSubmit();
    field.focus();
  });
}

/* Pull-to-refresh on touch devices, on top of the browser's own overscroll
   behaviour (which reloads the whole page and loses scroll position). Only
   engages at the very top of the document, ignores gestures that start in a
   paused context, and never fires while a refresh is already in flight.

   Only what is marked with data-pull-content moves: the list, or the open thread below
   its bar. The bars at the top are never transformed, so they stay put while the gap
   below them opens up.
   The indicator lives inside <header> and is placed in CSS paint space
   (position: absolute; top: 100%), so it never needs measuring here: during
   iOS rubber-band overscroll the document paints shifted while all layout
   geometry (scrollY, getBoundingClientRect) stays frozen, so any JS-measured
   top would drift above the navbar mid-pull. */
export function pullTransform(pulled) {
  const distance = Math.min(Math.max(0, pulled) * 0.4, 120);
  return `translateY(${distance}px)`;
}

export function setupPullToRefresh(refresh) {
  if (!("ontouchstart" in window) || !resultsContainer()) {
    return;
  }
  // The pull feedback uses its own indicator, not [data-refresh-status]: the
  // results-status line is hidden below 768px, so the gesture would otherwise be
  // invisible on a phone. Move only the content below the navbar.
  const indicator = document.querySelector("[data-pull-indicator]");
  let content = []; // What moves; opening a thread replaces it.
  let startY = null;
  let pulled = 0;
  const threshold = 70;
  let hideTimer = null;
  let resetTimer = null;

  // The indicator's position is owned entirely by CSS (absolute, just below
  // the header); JS only toggles visibility and text.
  function showPull(label) {
    if (!indicator) {
      return;
    }
    clearTimeout(hideTimer);
    if (!label) {
      delete indicator.dataset.active;
      indicator.textContent = "";
      return;
    }
    indicator.dataset.active = "true";
    indicator.textContent = label;
  }

  function resetContent(animate = true) {
    clearTimeout(resetTimer);
    const clean = () => {
      content.forEach(({ style }) => {
        style.removeProperty("transition");
        style.removeProperty("transform");
      });
    };
    // A transform also moves what is fixed to the screen, such as the buttons for the selected
    // threads: they would be gone before the click that follows this touch.
    if (!animate || !content.some(({ style }) => style.transform)) {
      clean();
      return;
    }
    content.forEach(({ style }) => {
      style.transition = "transform 180ms ease-out";
      style.transform = "translateY(0)";
    });
    resetTimer = setTimeout(clean, 200);
  }

  function pausedContext() {
    return Boolean(
      document.querySelector("dialog[open], details[data-row-menu][open], [data-selection-mode]") || (isPhone() && replyIsOpen())
    );
  }

  if (window.htmx) {
    // Keep the content wrapper clean when htmx replaces the results region.
    document.body.addEventListener("htmx:afterSwap", (event) => {
      if (event.detail && event.detail.target && event.detail.target.matches("[data-inbox-results]")) {
        resetContent(false);
      }
    });
  }

  document.addEventListener(
    "touchstart",
    (event) => {
      if (window.scrollY > 0 || event.touches.length !== 1 || pausedContext() || event.target.closest("dialog, details[data-row-menu]")) {
        startY = null;
        return;
      }
      resetContent(false);
      content = Array.from(document.querySelectorAll("[data-pull-content]"));
      startY = event.touches[0].clientY;
      pulled = 0;
    },
    { passive: true }
  );

  document.addEventListener(
    "touchmove",
    (event) => {
      if (startY === null || event.touches.length !== 1) {
        return;
      }
      pulled = event.touches[0].clientY - startY;
      if (pulled > 0 && window.scrollY === 0 && !pausedContext()) {
        clearTimeout(resetTimer);
        content.forEach(({ style }) => {
          style.transition = "none";
          style.transform = pullTransform(pulled);
        });
        showPull(pulled >= threshold ? "Release to refresh" : "Pull to refresh");
      }
    },
    { passive: true }
  );

  document.addEventListener(
    "touchcancel",
    () => {
      startY = null;
      pulled = 0;
      resetContent();
      showPull("");
    },
    { passive: true }
  );

  document.addEventListener(
    "touchend",
    () => {
      const shouldRefresh = startY !== null && pulled >= threshold && window.scrollY === 0 && !pausedContext();
      startY = null;
      pulled = 0;
      resetContent();
      if (shouldRefresh) {
        showPull("Refreshing…");
        if (refresh.trigger) {
          refresh.trigger();
        }
        hideTimer = setTimeout(() => {
          showPull("");
        }, 1200);
      } else {
        showPull("");
        if (refresh.repaint) {
          refresh.repaint();
        }
      }
    },
    { passive: true }
  );
}
