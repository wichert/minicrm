/* Keyboard shortcuts.

                  list                       open thread
     j / k        move the focus             next / previous thread
     Enter, o     open the row
     r                                       reply
     c / s        complete / spam the row    complete / spam the thread
     x            select the row
     /            search                     search, when the list is next to the thread
     Esc          leave the row              close the reply, then the thread

   The row that a shortcut works on is always the one that has the focus. Menus and dialogs
   handle Escape themselves, before any of this. While focus is inside an email, the page
   does not see the keys: that is a limit of the sandboxed frame. */

import { closeReply, openReply, replyIsOpen } from "./reply.js";
import { isTyping, rowLink, sideBySide, threadPanel, threadRows, workspace } from "./workspace.js";

const focusedRow = () => document.activeElement?.closest("[data-thread-row]");

function focusRow(row) {
  if (row) {
    rowLink(row).focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  }
}

// The first form that sets this status, also from a menu that is closed.
function transitionForm(root, status) {
  return Array.from(root?.querySelectorAll('form[action$="/transition"]') || []).find(
    (form) => form.querySelector("input[name=status]")?.value === status
  );
}

function searchField() {
  return document.querySelector("#inbox-filters input[type=search]");
}

function escapeFrom(target) {
  if (target === searchField()) {
    if (target.defaultValue) {
      target.closest("form").querySelector("[data-clear-search]")?.click();
    }
    target.value = "";
    target.blur();
    return true;
  }
  const inPanel = threadPanel()?.contains(target);
  if (inPanel && replyIsOpen()) {
    closeReply();
    return true;
  }
  if (isTyping(target)) {
    // A select uses Escape to close its list.
    if (!target.closest("select")) {
      target.blur();
    }
    return true;
  }
  return false;
}

function inThread(event) {
  const press = (selector) => threadPanel().querySelector(selector)?.click();
  const panel = threadPanel();
  if ((panel.inert || panel.hasAttribute("aria-busy")) && ["r", "c", "s"].includes(event.key)) {
    return undefined; // The last action is still being saved, or another thread is on its way.
  }
  switch (event.key) {
    case "j":
      return press("[data-next-thread]");
    case "k":
      return press("[data-previous-thread]");
    case "r":
      return openReply();
    case "c":
      return transitionForm(threadPanel(), "completed")?.querySelector("button").click();
    case "s":
      return transitionForm(threadPanel(), "spam")?.querySelector("button").click();
    case "Escape":
      return replyIsOpen() ? closeReply() : press("[data-close-thread]");
  }
}

function inList(event) {
  const rows = threadRows();
  const row = focusedRow();
  // After closing a thread, moving on starts from its row.
  const index = rows.indexOf(row || document.querySelector("[data-last-open]"));
  switch (event.key) {
    case "j":
      return focusRow(rows[Math.min(index + 1, rows.length - 1)]);
    case "k":
      return focusRow(rows[index < 0 ? rows.length - 1 : Math.max(index - 1, 0)]);
    case "Escape":
      return row && document.activeElement.blur();
    case "Enter":
    case "o":
      return row && rowLink(row).click();
    case "c":
      return transitionForm(row, "completed")?.querySelector("button").click();
    case "s":
      return transitionForm(row, "spam")?.querySelector("button").click();
    case "x": {
      const check = row?.querySelector("[data-select-thread]");
      if (check && !check.disabled) {
        check.checked = !check.checked;
        check.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  }
}

const SCROLL_KEYS = ["PageDown", "PageUp", "Home", "End", "ArrowDown", "ArrowUp", " "];

// Side by side the page itself does not scroll. After a page load nothing has the focus, so
// the part that is in use gets it, and the browser scrolls that with the same key press.
function focusScroller(event) {
  if (document.activeElement !== document.body || !SCROLL_KEYS.includes(event.key) || !sideBySide()) {
    return;
  }
  const part = workspace().dataset.view === "thread" ? "[data-thread-scroll]" : "[data-list-scroll]";
  document.querySelector(part)?.focus({ preventScroll: true });
}

const KEYS = ["j", "k", "r", "c", "s", "x", "o", "Enter", "Escape", "/"];

export function setupKeyboardNav() {
  if (!workspace()) {
    return;
  }
  document.addEventListener("keydown", focusScroller);
  document.addEventListener("keydown", (event) => {
    const { key, target } = event;
    // The editor claims Escape, but does nothing with it.
    const handled = event.defaultPrevented && !(key === "Escape" && target.closest(".reply-editor"));
    if (handled || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || !KEYS.includes(key)) {
      return;
    }
    if (document.querySelector("dialog[open], details[data-row-menu][open]")) {
      return;
    }
    if (key === "Escape" ? escapeFrom(target) : isTyping(target)) {
      if (key === "Escape") {
        event.preventDefault();
      }
      return;
    }
    // Links and buttons keep their own Enter.
    if (key === "Enter" && target.closest("a, button, summary")) {
      return;
    }
    if (key === "/") {
      const search = searchField();
      if (search?.getClientRects().length) {
        event.preventDefault();
        search.focus();
        search.select();
      }
      return;
    }
    if (event.repeat && (key === "c" || key === "s")) {
      return; // Holding the key must not handle one thread after another.
    }
    event.preventDefault();
    if (workspace().dataset.view === "thread") {
      inThread(event);
    } else {
      inList(event);
    }
  });
}
