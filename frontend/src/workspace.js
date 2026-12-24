/* The workspace: the list and the open thread on one page. */

export const workspace = (doc = document) => doc.querySelector("[data-workspace]");
export const threadPanel = (doc = document) => doc.getElementById("thread-panel");
export const threadRows = (doc = document) => Array.from(doc.querySelectorAll("[data-thread-row]"));
export const threadRow = (id, doc = document) => threadRows(doc).find((row) => id && row.dataset.threadRow === id);
export const rowLink = (row) => row.querySelector("a.thread-link");

/* From this width the list and the thread sit side by side and scroll separately;
   threads.css uses the same number. Below it the page itself scrolls. */
export const sideBySide = () => Boolean(window.matchMedia?.("(min-width: 1280px)").matches);

// Phones have a layout of their own; see phone.css, which uses the same number.
export const isPhone = () => Boolean(window.matchMedia?.("(max-width: 768px)").matches);

// The list is loaded without knowing which thread is open, so the row is marked here.
export function markCurrentRow(id = threadPanel()?.dataset.threadId) {
  threadRows().forEach((row) => {
    if (id && row.dataset.threadRow === id) {
      row.setAttribute("aria-current", "true");
    } else {
      row.removeAttribute("aria-current");
    }
  });
}

export const isTyping = (target) =>
  Boolean(target?.closest("textarea, select, [contenteditable=true], input:not([type=checkbox], [type=radio], [type=submit])"));

// Someone who is typing somewhere else, such as in the search field, keeps the focus there.
export const isTypingOutside = (panel) => !panel.contains(document.activeElement) && isTyping(document.activeElement);
