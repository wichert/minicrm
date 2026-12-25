/* The position of the open thread in the list: "3 of 20", and what is above and below. */

import { rowLink, threadPanel, threadRows } from "./workspace.js";

// Where the open thread was last seen. It can drop out of the list while it is open, for
// example after Start working in the New tab; what then took its place is the next one.
let lastIndex = 0;

// Another list has nothing to do with the old place: its first thread is the next one.
export function resetPosition() {
  lastIndex = 0;
}

export function neighbours(id = threadPanel()?.dataset.threadId) {
  const rows = threadRows();
  const index = rows.findIndex((row) => row.dataset.threadRow === id);
  if (index >= 0 && id === threadPanel()?.dataset.threadId) {
    lastIndex = index;
  }
  const place = index >= 0 ? index : Math.min(lastIndex, rows.length);
  return {
    index,
    count: rows.length,
    previous: rows[place - 1],
    next: rows[index >= 0 ? index + 1 : place],
  };
}

export function positionText({ index, count }, hasMore) {
  return index < 0 ? "Not in this list" : `${index + 1} of ${count}${hasMore ? "+" : ""}`;
}

export function updatePosition() {
  const nav = threadPanel()?.querySelector("[data-thread-nav]");
  if (!nav || !document.querySelector("[data-list]")) {
    return;
  }
  const at = neighbours();
  nav.hidden = false;
  nav.querySelector("[data-thread-position]").textContent = positionText(
    at,
    document.querySelector("[data-inbox-results]")?.hasAttribute("data-has-more")
  );
  // aria-disabled instead of disabled, so that a button keeps the focus at the last thread.
  nav.querySelector("[data-previous-thread]").setAttribute("aria-disabled", String(!at.previous));
  nav.querySelector("[data-next-thread]").setAttribute("aria-disabled", String(!at.next));
}

// Returns the URL of the thread above (-1) or below (1) this one, if there is one.
export function neighbourURL(direction, id) {
  const { previous, next } = neighbours(id);
  const row = direction < 0 ? previous : next;
  return row && rowLink(row).href;
}
