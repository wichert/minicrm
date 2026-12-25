import { vi } from "vitest";

export const A = "aaaaaaaa-0000-4000-8000-000000000001";
export const B = "aaaaaaaa-0000-4000-8000-000000000002";
export const C = "aaaaaaaa-0000-4000-8000-000000000003";

export const row = (id, query = "") => `
  <tr class="thread-row" data-thread-row="${id}" data-row-href="/threads/${id}${query}">
    <td><input type="checkbox" value="${id}" data-select-thread></td>
    <td><a class="thread-link" href="/threads/${id}${query}">Thread ${id.slice(-1)}</a></td>
  </tr>`;

export const region = (ids, query = "", more = false) => `
  <div data-inbox-results id="inbox-results-region" hx-get="/threads${query}"${more ? " data-has-more" : ""}>
    <table><tbody>${ids.map((id) => row(id, query)).join("")}</tbody></table>
  </div>`;

export const panel = (id, { body = "", head = "", messages = '<details class="message" data-email="m1" open></details>', reply = "" } = {}) => `
  <section class="ws-thread" id="thread-panel" data-thread-id="${id}">
    <header data-part="head">
      <a class="back-link" href="/threads" data-close-thread>Back</a>
      <div data-thread-nav hidden><span data-thread-position></span>
        <button type="button" data-previous-thread></button><button type="button" data-next-thread></button></div>
      ${head}
      <h1 tabindex="-1" data-thread-heading>Thread ${id.slice(-1)}</h1>
    </header>
    <div data-part="context"></div>
    <div data-part="messages">${messages}</div>
    <div data-part="activity"></div>
    <section data-part="reply" ${reply}>${body}</section>
  </section>`;

export const answer = (id, parts, flash = "") =>
  `<title>Thread ${id.slice(-1)} — MiniCRM</title>${panel(id, parts)}<div id="flash-region">${flash}</div>`;

// The parts of the reply around the form; pass "data-reply" as `reply` to panel().
export const replyDock = (form) => `
  <button type="button" data-open-reply aria-expanded="false"><span data-reply-label data-reply-to="Ann">Reply<span> to Ann</span></span></button>
  <div class="reply-card"><button type="button" data-close-reply>Minimize</button>${form}</div>`;

// jsdom has no dialogs. As in a browser, the close event comes later than the close.
export function fakeDialog(dialog) {
  dialog.returnValue = "";
  dialog.showModal = vi.fn(() => {
    if (dialog.open) {
      throw new Error("already open");
    }
    dialog.setAttribute("open", "");
  });
  dialog.close = vi.fn((value) => {
    if (!dialog.open) {
      return;
    }
    dialog.removeAttribute("open");
    if (value !== undefined) {
      dialog.returnValue = value;
    }
    setTimeout(() => dialog.dispatchEvent(new Event("close")));
  });
  return dialog;
}

export function page({ ids = [A, B, C], query = "", open = null, parts, more = false } = {}) {
  document.body.innerHTML = `
    <main id="main-content" tabindex="-1"><div id="flash-region"></div>
      <div data-workspace data-view="${open ? "thread" : "list"}" data-list-title="Threads — MiniCRM">
        <form class="filter-inline" id="inbox-filters"><input type="hidden" name="status" value=""><input type="search" name="q"></form>
        <section data-list><div data-list-scroll>${region(ids, query, more)}</div></section>
        ${open ? panel(open, parts) : '<section class="ws-thread" id="thread-panel"></section>'}
      </div>
    </main>
    <dialog id="confirm-dialog"><p data-confirm-message></p>
      <button data-confirm-cancel></button><button data-confirm-accept></button></dialog>`;
  const dialog = fakeDialog(document.getElementById("confirm-dialog"));
  Element.prototype.scrollIntoView = vi.fn();
  window.scrollTo = vi.fn();
  return dialog;
}

export const response = (text, status = 200) => Promise.resolve({ ok: status < 400, status, text: () => Promise.resolve(text) });

// Lets every promise and queued event run.
export const settled = () => new Promise((resolve) => setTimeout(resolve, 20));
