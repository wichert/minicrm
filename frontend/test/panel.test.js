import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPanel, unmountPanel } from "../src/panel.js";
import { A, page, panel, replyDock } from "./helpers.js";

/* A long queue is handled on one page, so a thread must not leave anything behind. */

const form = `<form class="reply-form" data-draft-url="/threads/${A}/draft"><textarea name="body_text"></textarea>
  <input type="hidden" name="body_formatting" value=""><input type="hidden" name="draft_revision" value="1"><span data-draft-status></span>
  <input type="checkbox" name="recipient" value="ann@client.example" checked>
  <div data-attachment-field><span data-attachment-status></span><input type="file" name="attachment" multiple data-max-bytes="100">
    <ul data-attachment-list hidden></ul><template><li></li></template></div>
  <button type="submit">Send</button></form>`;

// jsdom has no DataTransfer; attachments.js uses it to build a FileList. No files here.
beforeEach(() => {
  const { files } = Object.assign(document.createElement("input"), { type: "file" });
  vi.stubGlobal("DataTransfer", class { files = files; });
});

afterEach(() => {
  unmountPanel();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the open thread", () => {
  it("leaves no listeners behind on the page", () => {
    vi.spyOn(window, "fetch").mockReturnValue(new Promise(() => {}));
    let listening = 0;
    for (const target of [window, document, document.body]) {
      const add = target.addEventListener.bind(target);
      const remove = target.removeEventListener.bind(target);
      vi.spyOn(target, "addEventListener").mockImplementation((type, fn, options) => {
        listening++;
        options?.signal?.addEventListener("abort", () => listening--);
        add(type, fn, options);
      });
      vi.spyOn(target, "removeEventListener").mockImplementation((type, fn, options) => {
        listening--;
        remove(type, fn, options);
      });
    }
    const parts = { body: replyDock(form), reply: "data-reply" };
    page({ open: A, parts });
    mountPanel();
    const first = listening;
    expect(first).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) {
      document.getElementById("thread-panel").outerHTML = panel(A, parts);
      mountPanel();
    }
    expect(listening).toBe(first);
    unmountPanel();
    expect(listening).toBe(0);
  });

  it("starts the editor before the draft, which compares with what the editor made of it", () => {
    page({ open: A, parts: { body: replyDock(form), reply: "data-reply" } });
    const order = [];
    vi.spyOn(window, "fetch").mockImplementation(() => {
      order.push("draft");
      return new Promise(() => {});
    });
    const { signal } = new AbortController();
    document.addEventListener("minicrm:mount", () => order.push("editor"), { once: true, signal });
    mountPanel();
    expect(order).toEqual(["editor", "draft"]);
  });
});
