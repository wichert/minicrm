/* The workspace: the list and the open thread on one page. */

export const workspace = (doc = document) => doc.querySelector("[data-workspace]");
export const threadPanel = (doc = document) => doc.getElementById("thread-panel");

// The list is loaded without knowing which thread is open, so the row is marked here.
export function markCurrentRow(doc = document) {
  const id = threadPanel(doc)?.dataset.threadId;
  doc.querySelectorAll("[data-thread-row]").forEach((row) => {
    if (id && row.dataset.threadRow === id) {
      row.setAttribute("aria-current", "true");
    } else {
      row.removeAttribute("aria-current");
    }
  });
}
