import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A, answer, B, C, page, region, response, settled } from "./helpers.js";

/* Opening, switching and closing threads: what is on screen and what is in the browser's
   history must always agree. The modules keep state, so every test loads them anew. */

let route;
let chrome;
let signals;
const at = () => window.location.pathname + window.location.search;
const view = () => document.querySelector("[data-workspace]").dataset.view;
const openID = () => document.getElementById("thread-panel").dataset.threadId;

async function start(url, options) {
  window.history.pushState(null, "", url);
  const dialog = page(options);
  chrome.setupConfirmDialog(() => null);
  route.setupRoute();
  return dialog;
}

beforeEach(async () => {
  vi.resetModules();
  // Listeners on window and document would otherwise pile up between tests.
  signals = new AbortController();
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((type, fn, options) => {
      const given = typeof options === "object" ? options : { capture: Boolean(options) };
      add(type, fn, given);
      signals.signal.addEventListener("abort", () => target.removeEventListener(type, fn, given));
    });
  }
  window.htmx = { ajax: vi.fn(), trigger: vi.fn() };
  window.fetch = vi.fn((url) => response(answer(new URL(url, "http://x").pathname.split("/")[2])));
  chrome = await import("../src/chrome.js");
  route = await import("../src/route.js");
});

afterEach(() => {
  signals.abort();
  vi.restoreAllMocks();
  delete window.htmx;
});

describe("listQuery", () => {
  it("keeps the filters that say something, in a fixed order", () => {
    expect(route.listQuery("?q=a+b&status=new&assignee=&sort=newest&nolist=1")).toBe("?status=new&q=a+b");
    expect(route.listQuery("?sort=longest_waiting")).toBe("?sort=longest_waiting");
    expect(route.listQuery("")).toBe("");
  });
});

describe("opening and closing", () => {
  it("adds one history entry, however many threads are read", async () => {
    await start("/threads?status=new", { query: "?status=new" });
    const entries = window.history.length;
    await route.openThread(`/threads/${A}?status=new`);
    expect([view(), openID(), at()]).toEqual(["thread", A, `/threads/${A}?status=new`]);
    expect(document.title).toBe("Thread 1 — MiniCRM");
    expect(document.activeElement.textContent).toBe("Thread 1");
    await route.openThread(`/threads/${B}?status=new`);
    expect(openID()).toBe(B);
    expect(document.querySelectorAll("[aria-current=true]").length).toBe(1);
    expect(window.history.length).toBe(entries + 1);

    route.closeThread();
    await settled();
    expect([view(), openID(), at()]).toEqual(["list", undefined, "/threads?status=new"]);
    expect(document.title).toBe("Threads — MiniCRM");
    expect(document.activeElement.textContent).toBe("Thread 2");
    expect(document.querySelector("[data-last-open]").dataset.threadRow).toBe(B);
  });

  it("closes a thread that was loaded directly without leaving the site", async () => {
    await start(`/threads/${A}`, { open: A, query: "?status=completed" });
    expect(at()).toBe(`/threads/${A}?status=completed`); // The list next to it has these filters.
    const entries = window.history.length;
    route.closeThread();
    await settled();
    expect([view(), at(), window.history.length]).toEqual(["list", "/threads?status=completed", entries]);
  });

  it("shows only the last of several threads that were opened quickly", async () => {
    const answers = {};
    window.fetch = vi.fn(
      (url, { signal }) =>
        new Promise((resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error(), { name: "AbortError" })));
          answers[url.split("/")[2]] = () => resolve({ status: 200, text: () => Promise.resolve(answer(url.split("/")[2])) });
        })
    );
    await start("/threads");
    const first = route.openThread(`/threads/${A}`);
    const second = route.openThread(`/threads/${B}`);
    answers[A]();
    answers[B]();
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect([openID(), at()]).toEqual([B, `/threads/${B}`]);
    expect(document.querySelector(".flash")).toBeNull();
  });

  it("stays on the list when the thread cannot be loaded", async () => {
    await start("/threads");
    window.fetch = vi.fn(() => Promise.reject(new TypeError("offline")));
    expect(await route.openThread(`/threads/${A}`)).toBe(false);
    expect([view(), at()]).toEqual(["list", "/threads"]);
    expect(document.querySelector("[aria-current=true]")).toBeNull();
    expect(document.querySelector(".flash-error").textContent).toContain("could not be opened");
  });

  it("says that the session expired and does not navigate", async () => {
    await start("/threads");
    window.fetch = vi.fn(() => response("session expired", 401));
    await route.openThread(`/threads/${A}`);
    expect(at()).toBe("/threads");
    expect(document.querySelector(".flash-error a").getAttribute("href")).toBe("/threads");
    expect(document.querySelector(".flash-error").textContent).toContain("session has expired");
  });

  it("shows the server's error in the place of the thread", async () => {
    await start("/threads");
    window.fetch = vi.fn(() =>
      response('<title>Thread not found — MiniCRM</title><section id="thread-panel"><h1>Thread not found</h1></section>', 404)
    );
    await route.openThread(`/threads/${A}`);
    expect(view()).toBe("thread");
    expect(document.activeElement.textContent).toBe("Thread not found");
  });

  it("clears the selection when a thread opens", async () => {
    await start("/threads");
    document.querySelector("[data-select-thread]").checked = true;
    await route.openThread(`/threads/${B}`);
    expect(document.querySelector("[data-select-thread]:checked")).toBeNull();
  });

  it("opens a thread on a plain click and leaves other clicks to the browser", async () => {
    await start("/threads");
    window.addEventListener("click", (event) => event.preventDefault()); // jsdom cannot navigate.
    const click = (init) =>
      document.querySelector("a.thread-link").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    click({ metaKey: true });
    click({ ctrlKey: true });
    click({ button: 1 });
    expect(window.fetch).not.toHaveBeenCalled();
    click({});
    await settled();
    expect(openID()).toBe(A);
  });
});

describe("filters", () => {
  const replaceList = (query) => {
    document.getElementById("inbox-results-region").outerHTML = region([B, C], query, true);
    route.listChanged();
  };

  it("adds a history entry in the list, and replaces it next to a thread", async () => {
    await start("/threads");
    let entries = window.history.length;
    replaceList("?status=new&q=&assignee=");
    expect([at(), window.history.length]).toEqual(["/threads?status=new", entries + 1]);
    replaceList("?status=new&q=&assignee="); // The next poll changes nothing.
    expect(window.history.length).toBe(entries + 1);

    await route.openThread(`/threads/${B}?status=new`);
    entries = window.history.length;
    replaceList("?status=completed");
    expect([at(), window.history.length]).toEqual([`/threads/${B}?status=completed`, entries]);
  });

  it("keeps filters that were chosen next to a thread after going back", async () => {
    await start("/threads?status=new", { query: "?status=new" });
    await route.openThread(`/threads/${B}?status=new`);
    replaceList("?status=completed");
    window.history.back();
    await settled();
    expect([view(), at()]).toEqual(["list", "/threads?status=completed"]);
    expect(window.htmx.ajax).not.toHaveBeenCalled();
  });

  it("loads the list again when going back to other filters", async () => {
    await start("/threads?q=ann", { query: "?q=ann" });
    replaceList("?q=bob");
    window.history.back();
    await settled();
    expect(window.htmx.ajax).toHaveBeenCalledWith("GET", "/threads?q=ann", expect.anything());
    expect(document.querySelector("[name=q]").value).toBe("ann");
  });
});

describe("position", () => {
  const text = () => document.querySelector("[data-thread-position]").textContent;

  it("follows the list, also when the thread drops out of it", async () => {
    await start("/threads");
    await route.openThread(`/threads/${B}`);
    expect(text()).toBe("2 of 3");
    document.getElementById("inbox-results-region").outerHTML = region([A, C], "", true);
    route.listChanged();
    expect(text()).toBe("Not in this list");
    document.querySelector("[data-next-thread]").click();
    await settled();
    expect(openID()).toBe(C); // What took its place.
    expect(text()).toBe("2 of 2+");
    expect(document.querySelector("[data-next-thread]").getAttribute("aria-disabled")).toBe("true");
  });
});

describe("unsaved replies", () => {
  const form = `<form data-draft-url="/threads/${A}/draft"><textarea name="body_text"></textarea>
    <input type="hidden" name="body_formatting" value=""><input type="hidden" name="draft_revision" value="1">
    <span data-draft-status></span><button type="submit">Send</button></form>`;
  let saves;

  function serve(status) {
    saves = [];
    window.fetch = vi.fn((url, options = {}) => {
      if (!url.endsWith("/draft")) {
        return response(answer(url.split("/")[2].split("?")[0]));
      }
      const put = options.method === "PUT";
      if (put) {
        saves.push(JSON.parse(options.body).body);
      }
      return Promise.resolve({
        ok: !put || status === 200,
        status: put ? status : 200,
        json: () => Promise.resolve({ revision: put ? "2" : "1", body: "", formatting: "", attachment_ids: [] }),
      });
    });
  }

  async function reply(status) {
    serve(status);
    const dialog = await start("/threads", { open: null });
    window.fetch.mockImplementationOnce(() => response(answer(A, form)));
    await route.openThread(`/threads/${A}`);
    await settled();
    document.querySelector("textarea").value = "Hello";
    return dialog;
  }

  it("saves before opening another thread, and updates the list", async () => {
    const dialog = await reply(200);
    expect(await route.openThread(`/threads/${B}`)).toBe(true);
    expect(saves).toEqual(["Hello"]);
    expect(dialog.showModal).not.toHaveBeenCalled();
    expect(window.htmx.trigger).toHaveBeenCalledWith(expect.anything(), "refresh");
  });

  it("asks when it cannot save, and stays", async () => {
    const dialog = await reply(500);
    const opening = route.openThread(`/threads/${B}`);
    await settled();
    expect(dialog.hasAttribute("open")).toBe(true);
    dialog.querySelector("[data-confirm-cancel]").click();
    expect(await opening).toBe(false);
    expect([openID(), at()]).toEqual([A, `/threads/${A}`]);
    expect(document.querySelector("textarea").value).toBe("Hello");
  });

  it("leaves without saving when the operator wants to", async () => {
    const dialog = await reply(409);
    const opening = route.openThread(`/threads/${B}`);
    await settled();
    dialog.querySelector("[data-confirm-accept]").click();
    expect(await opening).toBe(true);
    expect(openID()).toBe(B);
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false); // Nothing of the old thread is left.
  });

  it("puts the address back when Back is refused", async () => {
    const dialog = await reply(500);
    window.history.back();
    await settled();
    expect(dialog.hasAttribute("open")).toBe(true);
    dialog.querySelector("[data-confirm-cancel]").click();
    await settled();
    expect([view(), openID(), at()]).toEqual(["thread", A, `/threads/${A}`]);
    route.closeThread();
    await settled();
    dialog.querySelector("[data-confirm-accept]").click();
    await settled();
    expect([view(), at()]).toEqual(["list", "/threads"]);
  });
});
