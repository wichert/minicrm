import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A, answer, B, C, page, region, replyDock, response, settled } from "./helpers.js";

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
    await settled();
    const second = route.openThread(`/threads/${B}`);
    await settled();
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

  it("keeps a filter that was chosen while a thread was loading", async () => {
    await start("/threads");
    let deliver;
    window.fetch = vi.fn(() => new Promise((resolve) => (deliver = () => resolve({ status: 200, ok: true, text: () => Promise.resolve(answer(B)) }))));
    const entries = window.history.length;
    const opening = route.openThread(`/threads/${B}`);
    await settled();
    replaceList("?status=completed");
    deliver();
    expect(await opening).toBe(true);
    expect([openID(), at(), window.history.length]).toEqual([B, `/threads/${B}?status=completed`, entries + 1]);
    expect(window.htmx.ajax).not.toHaveBeenCalled();
  });

  it("shows the filters of the list in the form, but keeps text that is being typed", async () => {
    await start("/threads");
    document.querySelector("[name=q]").value = "half a wo";
    document.querySelector(".filter-inline").insertAdjacentHTML("beforeend", '<select name="assignee"><option value="">Anyone</option><option value="me">Me</option></select>');
    replaceList("?status=open&assignee=me");
    expect(document.querySelector("[name=assignee]").value).toBe("me");
    expect(document.querySelector("[name=q]").value).toBe("half a wo");
  });

  it("loads the list again when going back to other filters", async () => {
    await start("/threads?q=ann", { query: "?q=ann" });
    replaceList("?q=bob");
    window.history.back();
    await settled();
    expect(window.htmx.trigger).toHaveBeenCalledWith(expect.anything(), "htmx:abort");
    expect(window.htmx.ajax).toHaveBeenCalledWith("GET", "/threads?q=ann", expect.anything());
    expect(document.querySelector("[name=q]").value).toBe("ann");
  });

  it("goes back to the filters on screen when another list could not be loaded", async () => {
    await start("/threads?status=new&q=ann", { query: "?status=new&q=ann" });
    replaceList("?status=open");
    window.history.back();
    await settled();
    const fields = () => ["status", "q"].map((name) => document.querySelector(`[name=${name}]`).value);
    expect([at(), ...fields()]).toEqual(["/threads?status=new&q=ann", "new", "ann"]);
    route.listChanged({ failed: true }); // The list is still that of before.
    expect([at(), ...fields()]).toEqual(["/threads?status=open", "open", ""]);
  });

  it("undoes a filter that could not be applied, but not a search", async () => {
    await start("/threads");
    document.querySelector("[name=status]").value = "open";
    document.querySelector("[name=q]").value = "ann";
    route.listChanged({ failed: true });
    expect(document.querySelector("[name=status]").value).toBe("");
    expect(document.querySelector("[name=q]").value).toBe("ann");
  });

  it("keeps a filter that arrives just before a phone closes the thread", async () => {
    await start("/threads?status=new", { query: "?status=new" });
    await route.openThread(`/threads/${A}?status=new`);
    vi.stubGlobal("matchMedia", (query) => ({ matches: query.includes("max-width: 768px") }));
    let change; // The browser runs this one frame later.
    document.startViewTransition = (run) => {
      const updateCallbackDone = new Promise((resolve) => (change = () => resolve(run())));
      return { ready: Promise.resolve(), finished: updateCallbackDone, updateCallbackDone };
    };
    try {
      route.closeThread();
      await settled();
      replaceList("?status=spam");
      change();
      await settled();
      expect([view(), at()]).toEqual(["list", "/threads?status=spam"]);
      expect(window.htmx.ajax).not.toHaveBeenCalled();
    } finally {
      delete document.startViewTransition;
      vi.unstubAllGlobals();
    }
  });
});

describe("Back before the script runs", () => {
  it("closes the thread that is still on the page", async () => {
    await start("/threads?status=new", { query: "?status=new", open: A });
    await settled();
    expect([view(), openID(), at()]).toEqual(["list", undefined, "/threads?status=new"]);
  });

  it("loads the list of the address", async () => {
    await start("/threads?status=new", { query: "?status=open" });
    expect(at()).toBe("/threads?status=new");
    expect(window.htmx.ajax).toHaveBeenCalledWith("GET", "/threads?status=new", expect.anything());
    expect(document.querySelector("[name=status]").value).toBe("new");
  });
});

describe("Back and Forward while something is still loading", () => {
  it("does not open a thread after going back to the list", async () => {
    await start("/threads");
    await route.openThread(`/threads/${A}`);
    route.closeThread();
    await settled();
    const answers = slowly();
    window.history.forward();
    await settled();
    window.history.back();
    await settled();
    answers.forEach((deliver) => deliver());
    await settled();
    expect([view(), at()]).toEqual(["list", "/threads"]);
    expect(document.querySelector("[aria-busy], [aria-current=true]")).toBeNull();
  });

  it("starts from the open thread when the page was the answer to a form", async () => {
    await start(`/threads/${A}/reply`, { open: A, query: "?status=new" });
    expect(at()).toBe(`/threads/${A}?status=new`);
    expect(route.threadIsOpen()).toBe(true);
  });

  it("lets nobody type in a thread that is loaded again", async () => {
    await start("/threads");
    await route.openThread(`/threads/${A}`);
    const answers = slowly();
    const loading = route.reloadThread();
    await settled();
    expect(document.getElementById("thread-panel").inert).toBe(true);
    answers.forEach((deliver) => deliver());
    expect(await loading).toBe(true);
    expect(document.getElementById("thread-panel").inert).toBe(false);
  });
});

// Requests that are answered when the test says so.
function slowly(body) {
  const answers = [];
  window.fetch = vi.fn(
    (url, { signal } = {}) =>
      new Promise((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(Object.assign(new Error(), { name: "AbortError" })));
        answers.push(() => resolve({ status: 200, ok: true, text: () => Promise.resolve(answer(url.split("/")[2].split("?")[0], body)) }));
      })
  );
  return answers;
}

describe("two things at once", () => {
  it("keeps the thread closed for typing until the last of two reloads is done", async () => {
    await start("/threads");
    await route.openThread(`/threads/${A}`);
    const answers = slowly();
    const first = route.reloadThread();
    await settled();
    const second = route.reloadThread();
    await settled();
    answers[0]();
    expect(await first).toBe(false);
    expect(document.getElementById("thread-panel").inert).toBe(true);
    answers[1]();
    expect(await second).toBe(true);
    expect(document.getElementById("thread-panel").inert).toBe(false);
  });

  it("does not take the focus away from someone who is typing", async () => {
    await start("/threads");
    await route.openThread(`/threads/${A}`);
    const answers = slowly();
    const opening = route.openThread(`/threads/${B}`);
    await settled();
    document.querySelector("[name=q]").focus();
    answers.forEach((deliver) => deliver());
    expect(await opening).toBe(true);
    expect([openID(), document.activeElement.name]).toEqual([B, "q"]);
  });

  it("moves on from the thread that is being opened", async () => {
    await start("/threads");
    await route.openThread(`/threads/${A}`);
    const answers = slowly();
    const next = document.querySelector("[data-next-thread]");
    next.click();
    next.click();
    await settled();
    answers.forEach((deliver) => deliver());
    await settled();
    expect(openID()).toBe(C);
  });
});

describe("actions on the open thread", () => {
  const complete = `<form method="post" action="/threads/${B}/transition" data-advance><input type="hidden" name="status" value="completed"><button type="submit">Mark complete</button></form>`;
  const assign = `<form method="post" action="/threads/${B}/assign"><select id="assignee" name="assignee_id"><option value="1" selected>Ann</option><option value="2">Bob</option></select></form>`;
  const flash = '<div class="flash">Done</div>';
  const closed = `<title>Threads — MiniCRM</title><section id="thread-panel"></section><div id="flash-region">${flash}</div>`;
  let posted;

  async function open(answerTo, options) {
    await start("/threads", options);
    window.fetch = vi.fn((url, request = {}) => {
      if (request.method !== "POST") {
        return response(answer(url.split("/")[2].split("?")[0], { head: complete + assign }));
      }
      posted = { url, body: request.body, headers: request.headers };
      return answerTo();
    });
    await route.openThread(`/threads/${B}`);
  }
  const submit = async (action) => {
    document.querySelector(`form[action$="${action}"]`).requestSubmit();
    await settled();
  };

  it("goes on to the thread below, in the same history entry", async () => {
    await open(() => response(answer(C, {}, flash)));
    const entries = window.history.length;
    await submit("/transition");
    expect(posted.url).toBe(`/threads/${B}/transition`);
    expect(posted.headers["HX-Request"]).toBe("true");
    expect(String(posted.body)).toBe(`status=completed&next_thread_id=${C}`);
    expect([openID(), at(), window.history.length]).toEqual([C, `/threads/${C}`, entries]);
    expect(document.querySelector(".flash").textContent).toBe("Done");
    expect(window.htmx.trigger).toHaveBeenCalledWith(expect.anything(), "refresh");
  });

  it("goes up from the last thread", async () => {
    await open(() => response(answer(A)), { ids: [A, B] });
    await submit("/transition");
    expect(posted.body.get("next_thread_id")).toBe(A);
  });

  it("closes when there is no other thread", async () => {
    await open(() => response(closed), { ids: [B] });
    await submit("/transition");
    expect(posted.body.get("next_thread_id")).toBe("");
    expect([view(), at()]).toEqual(["list", "/threads"]);
    expect(document.querySelector(".flash").textContent).toBe("Done");
  });

  it("updates the same thread without loading its messages again", async () => {
    await open(() => response(answer(B, { head: assign.replace('value="1" selected', 'value="1"').replace('value="2"', 'value="2" selected') })));
    const message = document.querySelector("details.message");
    message.open = false;
    document.getElementById("assignee").focus();
    document.getElementById("assignee").value = "2";
    await submit("/assign");
    expect(document.querySelector("details.message")).toBe(message);
    expect(message.open).toBe(false);
    expect(document.activeElement.id).toBe("assignee");
    expect(document.activeElement.value).toBe("2");
  });

  it("shows new messages and keeps what was unfolded", async () => {
    const two = '<details class="message" data-email="m1"></details><details class="message" data-email="m2" open></details>';
    await open(() => response(answer(B, { messages: two })));
    await submit("/assign");
    expect(Array.from(document.querySelectorAll("details.message"), (details) => details.open)).toEqual([true, true]);
  });

  it("puts the old assignee back when saving failed", async () => {
    await open(() => Promise.reject(new TypeError("offline")));
    document.getElementById("assignee").value = "2";
    await submit("/assign");
    expect(document.getElementById("assignee").value).toBe("1");
    expect(document.querySelector(".flash-error").textContent).toContain("may not have been saved");
    expect(document.getElementById("thread-panel").inert).toBe(false);
    expect(document.querySelector("[aria-busy]")).toBeNull();
  });

  it("keeps the thread when the server reports an error", async () => {
    await open(() => response('<section id="thread-panel"><div class="error-page"><p class="error-code">500</p><p>Try again.</p></div></section>', 500));
    await submit("/transition");
    expect(openID()).toBe(B);
    expect(document.querySelector(".flash-error").textContent).toContain("Try again.");
  });

  it("shows a refusal in the thread itself", async () => {
    await open(() => response(answer(B, { head: '<div role="alert">Not allowed</div>' }), 422));
    await submit("/transition");
    expect(document.querySelector("[role=alert]").textContent).toBe("Not allowed");
  });

  it("sends a form once, and waits for the answer before it opens another thread", async () => {
    let deliver;
    await open(() => new Promise((resolve) => (deliver = () => resolve({ status: 200, ok: true, text: () => Promise.resolve(answer(B, {}, flash)) }))));
    submit("/transition");
    submit("/transition");
    await settled();
    const posts = () => window.fetch.mock.calls.filter(([, request]) => request.method === "POST").length;
    expect(posts()).toBe(1);
    const opening = route.openThread(`/threads/${A}`);
    await settled();
    expect(openID()).toBe(B);
    deliver();
    expect(await opening).toBe(true);
    expect([openID(), at(), posts()]).toEqual([A, `/threads/${A}`, 1]);
    expect(document.querySelector(".flash").textContent).toBe("Done"); // It is still about the action.
  });

  it("keeps the filters that were chosen while it waited", async () => {
    let deliver;
    await open(() => new Promise((resolve) => (deliver = () => resolve({ status: 200, ok: true, text: () => Promise.resolve(answer(B)) }))));
    submit("/transition");
    await settled();
    const opening = route.openThread(`/threads/${A}`);
    document.getElementById("inbox-results-region").outerHTML = region([A, B], "?status=new");
    route.listChanged();
    deliver();
    expect(await opening).toBe(true);
    expect(at()).toBe(`/threads/${A}?status=new`);
    expect(window.htmx.ajax).not.toHaveBeenCalled();
  });

  it("keeps a reply on screen when its thread is gone", async () => {
    const body = `<form method="post" action="/threads/${B}/reply" data-draft-url="/x"><textarea name="body_text">Hello</textarea></form>`;
    await open(() => response('<section id="thread-panel"><div class="error-page"><p>Not found.</p></div></section>', 404));
    document.querySelector("[data-part=reply]").innerHTML = body;
    await submit("/reply");
    expect(document.querySelector("textarea").value).toBe("Hello");
    expect(document.querySelector(".flash-error").textContent).toContain("Not found.");
  });

  it("asks whether to leave right after a confirmed action", async () => {
    const dialog = await start(`/threads/${A}`, { open: A, parts: { head: complete.replace("data-advance", 'data-confirm="Complete it?"') } });
    document.querySelector("[data-part=reply]").innerHTML = `<form data-draft-url="/threads/${A}/draft"><textarea name="body_text"></textarea>
      <input type="hidden" name="body_formatting" value=""><input type="hidden" name="draft_revision" value="1"><span data-draft-status></span><button>Send</button></form>`;
    window.fetch = vi.fn((url, { method } = {}) =>
      Promise.resolve({ ok: method !== "PUT", status: method === "PUT" ? 409 : 200, json: () => Promise.resolve({ revision: "1", body: "", formatting: "", attachment_ids: [] }) })
    );
    const { mountPanel } = await import("../src/panel.js");
    mountPanel();
    await settled();
    document.querySelector("textarea").value = "Hello";
    await submit("/transition");
    dialog.querySelector("[data-confirm-accept]").click();
    await settled();
    await settled();
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector("[data-confirm-message]").textContent).toContain("not saved completely");
  });

  it("stays to show a refusal, also when another thread was asked for", async () => {
    let deliver;
    await open(() => new Promise((resolve) => (deliver = () => resolve({ status: 422, ok: false, text: () => Promise.resolve(answer(B, { head: "Refused" })) }))));
    submit("/transition");
    await settled();
    const opening = route.openThread(`/threads/${A}`);
    deliver();
    expect(await opening).toBe(false);
    expect([openID(), at()]).toEqual([B, `/threads/${B}`]);
    expect(document.getElementById("thread-panel").textContent).toContain("Refused");
  });
});

describe("the reply on a phone", () => {
  const parts = {
    body: replyDock('<form class="reply-form" method="post" action="/threads/x/reply" data-draft-url="/x"><textarea name="body_text"></textarea><input type="hidden" name="body_formatting" value=""><input type="hidden" name="draft_revision" value="1"><span data-draft-status></span><button type="submit">Send</button></form>'),
    reply: "data-reply",
  };
  const open = () => document.querySelector("[data-reply]").hasAttribute("data-reply-open");
  const press = async (selector) => {
    document.querySelector(selector).click();
    await settled();
  };
  const go = async (steps) => {
    window.history.go(steps);
    await settled();
  };
  let layout; // The media query that matches.
  let layoutChanged;
  const turn = (query) => {
    layout = query;
    layoutChanged.dispatchEvent(new Event("change"));
  };

  beforeEach(async () => {
    layout = "max-width: 768px";
    layoutChanged = new EventTarget();
    vi.stubGlobal("matchMedia", (query) => ({
      matches: query.includes(layout),
      addEventListener: (...listener) => layoutChanged.addEventListener(...listener),
    }));
    window.fetch = vi.fn((url, { method } = {}) =>
      method === "POST" || !url.endsWith("/x")
        ? response(answer(method === "POST" ? A : url.split("/")[2], parts))
        : Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ revision: "1", body: "", formatting: "", attachment_ids: [] }) })
    );
    await start("/threads");
    await route.openThread(`/threads/${A}`);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("has its own history entry", async () => {
    const entries = window.history.length;
    await press("[data-open-reply]");
    expect([open(), at(), window.history.length]).toEqual([true, `/threads/${A}`, entries + 1]);
    await go(-1);
    expect([open(), view()]).toEqual([false, "thread"]);
    await go(1);
    expect(open()).toBe(true);
    await press("[data-close-reply]");
    expect([open(), window.history.state.reply]).toEqual([false, undefined]);
    await go(-1);
    expect(view()).toBe("list");
  });

  it("leaves that entry when the reply is sent", async () => {
    await press("[data-open-reply]");
    document.querySelector("textarea").value = "Hello";
    document.querySelector(".reply-form").requestSubmit();
    await settled();
    expect([open(), view(), window.history.state.reply]).toEqual([false, "thread", undefined]);
  });

  it("leaves that entry when another thread opens", async () => {
    const entries = window.history.length;
    await press("[data-open-reply]");
    route.openThread(`/threads/${B}`);
    await route.openThread(`/threads/${C}`); // Goes back only once.
    expect([openID(), at(), window.history.state.reply]).toEqual([C, `/threads/${C}`, undefined]);
    await press("[data-open-reply]");
    expect(window.history.length).toBe(entries + 1);
    await press("[data-close-reply]");
    expect([open(), openID()]).toEqual([false, C]);
    await go(-1);
    expect(view()).toBe("list");
  });

  it("closes together with the thread", async () => {
    await press("[data-open-reply]");
    route.closeThread();
    await settled();
    expect([view(), at()]).toEqual(["list", "/threads"]);
  });

  it("does not open while another thread is on its way", async () => {
    const answers = [];
    window.fetch = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    route.openThread(`/threads/${B}`);
    await settled();
    await press("[data-open-reply]");
    expect([open(), window.history.state.reply]).toEqual([false, undefined]);
  });

  it("gets its entry back when it could not be sent after Back", async () => {
    await press("[data-open-reply]");
    let answerNow;
    window.fetch = vi.fn(() => new Promise((resolve) => (answerNow = resolve)));
    document.querySelector("textarea").value = "Hello";
    document.querySelector(".reply-form").requestSubmit();
    await settled();
    await go(-1);
    const refused = { body: `<div class="form-errors">No</div>${parts.body}`, reply: "data-reply data-reply-open" };
    answerNow({ ok: false, status: 422, text: () => Promise.resolve(answer(A, refused)) });
    await settled();
    expect([open(), window.history.state.reply, document.activeElement.className]).toEqual([true, true, "form-errors"]);
    await go(-1);
    expect([open(), view()]).toEqual([false, "thread"]);
  });

  it("stays open for someone who is writing while the phone is turned", async () => {
    turn("none");
    document.querySelector("textarea").value = "Hello";
    turn("max-width: 768px");
    expect([open(), document.querySelector("[data-reply-label]").textContent]).toEqual([false, "Continue draft: Hello"]);
    turn("none");
    document.querySelector("textarea").focus();
    turn("max-width: 768px");
    expect([open(), window.history.state.reply, document.activeElement.name]).toEqual([true, true, "body_text"]);
  });

  it("keeps the list before this one when Back closes a sheet", async () => {
    await go(-1);
    document.querySelector("[data-inbox-results]").setAttribute("hx-get", "/threads?status=new");
    route.listChanged();
    const dialog = document.getElementById("confirm-dialog");
    dialog.showModal();
    await go(-1);
    expect([dialog.open, at()]).toEqual([false, "/threads?status=new"]);
    await go(-1);
    expect(at()).toBe("/threads");
  });

  it("finds the list where it was after Forward and Back", async () => {
    await go(-1);
    window.scrollY = 900;
    window.addEventListener("popstate", () => (window.scrollY = 0)); // As the browser does it.
    await go(1);
    expect(view()).toBe("thread");
    window.scrollTo.mockClear();
    await go(-1);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 900);
    window.scrollY = 0;
  });

  it("fits above the keyboard", async () => {
    const view = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: window.innerHeight });
    vi.stubGlobal("visualViewport", view);
    await route.openThread(`/threads/${B}`);
    const reply = document.querySelector("[data-reply]");
    expect(reply.hasAttribute("data-above-keyboard")).toBe(false);
    Object.assign(view, { offsetTop: 20, height: window.innerHeight - 300 });
    view.dispatchEvent(new Event("resize"));
    expect(reply.hasAttribute("data-above-keyboard")).toBe(true);
    expect(reply.style.getPropertyValue("--reply-top")).toBe("20px");
    expect(reply.style.getPropertyValue("--reply-height")).toBe(`${window.innerHeight - 300}px`);
  });

  it("closes only the dialog on top of it with Back", async () => {
    await press("[data-open-reply]");
    const dialog = document.getElementById("confirm-dialog");
    dialog.showModal();
    await go(-1);
    expect([dialog.open, open(), window.history.state.reply]).toEqual([false, true, true]);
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

    document.getElementById("inbox-results-region").outerHTML = region([A], "?q=x");
    route.listChanged();
    expect(document.querySelector("[data-next-thread]").getAttribute("aria-disabled")).toBe("false"); // A new list starts at its top.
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
    window.fetch.mockImplementationOnce(() => response(answer(A, { body: form })));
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

  it("adds the next thread to the history while Back is still saving", async () => {
    await reply(200);
    window.history.back();
    await vi.waitFor(() => expect(at()).toBe("/threads"));
    await route.openThread(`/threads/${B}`);
    await settled();
    expect([view(), openID(), at()]).toEqual(["thread", B, `/threads/${B}`]);
    route.closeThread();
    await settled();
    expect([view(), at()]).toEqual(["list", "/threads"]);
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
