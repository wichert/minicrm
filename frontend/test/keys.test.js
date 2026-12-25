import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupKeyboardNav } from "../src/keys.js";
import { setupReply } from "../src/reply.js";
import { setupRowMenus } from "../src/rows.js";
import { A, B, C, page, replyDock } from "./helpers.js";

/* Shortcuts work on what is on screen: the focused row, or the open thread. */

const form = (id, status) =>
  `<form method="post" action="/threads/${id}/transition"><input type="hidden" name="status" value="${status}"><button>${status}</button></form>`;
const reply = replyDock('<form class="reply-form"><textarea name="body_text"></textarea><button type="submit">Send</button></form>');

let clicked;
// The listeners are on the document, so they are set up once for all tests.
page();
setupRowMenus();
setupKeyboardNav();
document.addEventListener("click", (event) => {
  event.preventDefault();
  clicked.push(event.target.closest("a, button"));
});

function press(key, target = document.activeElement, init = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}
const focusedRow = () => document.activeElement.closest("[data-thread-row]")?.dataset.threadRow;

beforeEach(() => {
  clicked = [];
});

describe("in the list", () => {
  beforeEach(() => {
    page();
    document.querySelectorAll("[data-thread-row]").forEach((row) => {
      row.insertAdjacentHTML("beforeend", `<td><details data-row-menu>${form(row.dataset.threadRow, "completed")}</details></td>`);
    });
  });

  it("moves the focus through the rows", () => {
    press("j");
    expect(focusedRow()).toBe(A);
    press("j");
    press("j");
    press("j");
    expect(focusedRow()).toBe(C);
    press("k");
    expect(focusedRow()).toBe(B);
    press("Escape");
    expect(focusedRow()).toBeUndefined();
  });

  it("goes on from the thread that was closed", () => {
    document.querySelector(`[data-thread-row="${B}"]`).setAttribute("data-last-open", "");
    press("j");
    expect(focusedRow()).toBe(C);
  });

  it("opens, selects and completes the focused row, and does nothing without one", () => {
    press("c");
    press("o");
    press("x");
    expect(clicked).toEqual([]);
    press("j");
    press("o");
    expect(clicked.pop().textContent).toBe("Thread 1");
    press("x");
    expect(document.querySelector("[data-select-thread]:checked").value).toBe(A);
    press("c");
    expect(clicked.pop().form.getAttribute("action")).toBe(`/threads/${A}/transition`);
  });

  it("does nothing while someone types, or with a modifier", () => {
    const search = document.querySelector("[name=q]");
    search.focus();
    expect(press("j").defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(search);
    expect(press("j", document.body, { metaKey: true }).defaultPrevented).toBe(false);
  });
});

describe("keys that scroll", () => {
  const focused = () => ["list-scroll", "thread-scroll"].find((name) => document.activeElement.hasAttribute(`data-${name}`));
  beforeEach(() => vi.stubGlobal("matchMedia", (query) => ({ matches: query.includes("min-width: 1280px") })));
  afterEach(() => vi.unstubAllGlobals());

  it("scroll the list or the thread when nothing has the focus, side by side", () => {
    page();
    document.querySelector("[data-list-scroll]").tabIndex = -1;
    expect(press("PageDown").defaultPrevented).toBe(false);
    expect(focused()).toBe("list-scroll");
    page({ open: B, parts: { messages: '<div data-thread-scroll tabindex="-1"></div>' } });
    press(" ");
    expect(focused()).toBe("thread-scroll");
  });

  it("leave the focus where it is otherwise", () => {
    page();
    document.querySelector("[data-list-scroll]").tabIndex = -1;
    press("Tab");
    expect(document.activeElement).toBe(document.body);
    document.querySelector("a.thread-link").focus();
    press("PageDown");
    expect(focusedRow()).toBe(A);
    document.activeElement.blur();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    press("PageDown");
    expect(document.activeElement).toBe(document.body);
  });
});

describe("with a thread open", () => {
  const head = form(B, "spam") + form(B, "completed") + '<select><option>Ann</option></select>';

  beforeEach(() => {
    page({ open: B, parts: { head, body: reply, reply: "data-reply" } });
    setupReply(document.getElementById("thread-panel"));
    document.querySelector("[data-thread-heading]").focus();
  });

  it("works on the thread, whatever row had the focus before", () => {
    press("c");
    expect(clicked.pop().form.getAttribute("action")).toBe(`/threads/${B}/transition`);
    press("s");
    expect(clicked.pop().textContent).toBe("spam");
    press("j");
    expect(clicked.pop().hasAttribute("data-next-thread")).toBe(true);
    press("k");
    expect(clicked.pop().hasAttribute("data-previous-thread")).toBe(true);
  });

  it("does not handle one thread after another while the key is held", () => {
    press("c", document.activeElement, { repeat: true });
    expect(clicked).toEqual([]);
  });

  it("closes the menu, then the reply, then the thread", () => {
    press("r");
    document.querySelector("[data-list]").insertAdjacentHTML("beforeend", "<details data-row-menu open><summary>…</summary></details>");
    const field = document.querySelector("textarea");
    expect(document.activeElement).toBe(field);
    const dock = document.querySelector("[data-reply]");
    press("Escape");
    expect(document.querySelector("[data-row-menu]").open).toBe(false);
    expect(dock.hasAttribute("data-reply-open")).toBe(true);
    field.value = "Dear Ann,\n thanks";
    press("Escape", field);
    expect(dock.hasAttribute("data-reply-open")).toBe(false);
    expect(document.querySelector("[data-reply-label]").textContent).toBe("Continue draft: Dear Ann, thanks");
    expect(document.activeElement.hasAttribute("data-open-reply")).toBe(true);
    expect(clicked).toEqual([]);
    press("Escape");
    expect(clicked.pop().hasAttribute("data-close-thread")).toBe(true);
  });

  it("leaves Escape to a select and to a dialog", () => {
    press("Escape", document.querySelector("select"));
    document.getElementById("confirm-dialog").setAttribute("open", "");
    press("Escape", document.body);
    press("c", document.body);
    expect(clicked).toEqual([]);
  });

  it("closes the reply from the editor, which claims Escape for itself", () => {
    press("r");
    document.querySelector(".reply-form").insertAdjacentHTML("beforeend", '<div class="reply-editor" contenteditable="true" tabindex="0"></div>');
    const editor = document.querySelector(".reply-editor");
    editor.addEventListener("keydown", (event) => event.preventDefault());
    press("Escape", editor);
    expect(document.querySelector("[data-reply]").hasAttribute("data-reply-open")).toBe(false);
  });

  it("does not act on the old thread while another one is loading", () => {
    document.getElementById("thread-panel").setAttribute("aria-busy", "true");
    press("c", document.body);
    press("r", document.body);
    expect(clicked).toEqual([]);
    expect(document.querySelector("[data-reply]").hasAttribute("data-reply-open")).toBe(false);
  });

  it("waits while the last action is being saved", () => {
    document.getElementById("thread-panel").inert = true;
    press("c", document.body);
    expect(clicked).toEqual([]);
  });
});
