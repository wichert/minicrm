import { beforeEach, describe, expect, it, vi } from "vitest";
import { AUTOSAVE_DELAY_MS, createDraftAutoSaver } from "../src/draft.js";

/* The draft module owns the only frontend state that can lose a user's work:
   text typed into a reply that never reached the server. These tests pin the
   three behaviours that protect it — the autosave debounce, the 409 conflict
   path, and the beforeunload guard. */

function makeForm({ body = "", revision = "1", formatting = "markdown" } = {}) {
  document.body.innerHTML = `
    <form data-draft-url="/threads/t1/draft" class="reply-form">
      <textarea name="body_text"></textarea>
      <input type="hidden" name="body_formatting" value="${formatting}">
      <input type="hidden" name="draft_revision" value="${revision}">
      <span data-draft-status></span>
      <button type="button" data-save-draft>Save draft</button>
      <button type="button" data-discard-draft>Discard</button>
      <button type="submit">Send</button>
    </form>`;
  const form = document.querySelector("form");
  form.querySelector("textarea").value = body;
  return {
    form,
    field: form.querySelector("textarea"),
    revision: form.querySelector("input[name=draft_revision]"),
    status: form.querySelector("[data-draft-status]"),
    formatting: form.querySelector("input[name=body_formatting]"),
  };
}

function fakeTimers() {
  const pending = [];
  return {
    setTimeoutImpl: (fn, ms) => {
      pending.push({ fn, ms });
      return pending.length - 1;
    },
    clearTimeoutImpl: (id) => {
      if (pending[id]) {
        pending[id] = null;
      }
    },
    runAll() {
      pending.forEach((entry) => {
        if (entry) {
          entry.fn();
        }
      });
    },
    pending,
  };
}

function jsonResponse(body, status = 200) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
}

// The module reads the current draft with GET (which does carry a credentials
// option) and writes with PUT, so the fake branches on the method, not on
// whether options were passed.
function routedFetch({ onGet, onPut }) {
  return vi.fn((url, options) => {
    const method = (options && options.method) || "GET";
    if (method === "PUT") {
      return onPut(url, options);
    }
    return onGet(url, options);
  });
}

describe("createDraftAutoSaver", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("loads the server draft and adopts its revision", async () => {
    const parts = makeForm({ body: "", revision: "7" });
    const fetchImpl = routedFetch({
      onGet: () => jsonResponse({ revision: "7", body: "server text", formatting: "markdown" }),
      onPut: () => jsonResponse({ revision: "8" }),
    });
    const timers = fakeTimers();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl, ...timers });
    await saver.load();

    expect(saver.state.initialized).toBe(true);
    expect(saver.state.saved).toBe(JSON.stringify(["server text", "markdown", []]));
    // Remote text differing from the local field is not written back to the
    // textarea: the user keeps whatever they had typed.
    expect(parts.field.value).toBe("");
  });

  it("debounces changes and PUTs the new body with the current revision", async () => {
    const parts = makeForm({ body: "", revision: "3" });
    const fetchImpl = routedFetch({
      onGet: () => jsonResponse({ revision: "3", body: "", formatting: "markdown" }),
      onPut: () => jsonResponse({ revision: "4" }),
    });
    const timers = fakeTimers();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl, ...timers });
    await saver.load();

    parts.field.value = "hello";
    saver.changed();
    expect(timers.pending.filter(Boolean)).toHaveLength(1);
    expect(timers.pending[0].ms).toBe(AUTOSAVE_DELAY_MS);

    timers.runAll();
    await vi.waitFor(() => expect(parts.revision.value).toBe("4"));
    const put = fetchImpl.mock.calls.find(([, options]) => options && options.method === "PUT");
    expect(JSON.parse(put[1].body)).toEqual({ revision: "3", body: "hello", formatting: "markdown", attachment_ids: [], discard: false });
    expect(saver.state.saved).toBe(JSON.stringify(["hello", "markdown", []]));
  });

  it("stops autosaving and blocks submit after a 409 conflict", async () => {
    const parts = makeForm({ body: "", revision: "1" });
    const fetchImpl = routedFetch({
      onGet: () => jsonResponse({ revision: "1", body: "", formatting: "markdown" }),
      onPut: () => jsonResponse({}, 409),
    });
    const timers = fakeTimers();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl, ...timers });
    await saver.load();
    parts.field.value = "my text";
    saver.changed();
    timers.runAll();
    await vi.waitFor(() => expect(saver.state.conflicted).toBe(true));

    expect(parts.status.textContent).toMatch(/changed in another session/i);
    // The user's text is still theirs to copy; nothing overwrote it.
    expect(parts.field.value).toBe("my text");

    const event = { defaultPrevented: false, preventDefault: vi.fn() };
    saver.onSubmit(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(parts.status.textContent).toMatch(/changed in another session/i);

    // Further edits do not retry the save while conflicted.
    const callsBefore = fetchImpl.mock.calls.length;
    saver.changed();
    timers.runAll();
    expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  });

  it("blocks submit while the initial draft check is unfinished", async () => {
    const parts = makeForm();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl: routedFetch({ onGet: () => jsonResponse({ revision: "1" }), onPut: () => jsonResponse({ revision: "2" }) }), ...fakeTimers() });
    const event = { defaultPrevented: false, preventDefault: vi.fn() };
    saver.onSubmit(event);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(parts.status.textContent).toMatch(/wait for the draft/i);
  });

  it("allows submit once the draft is checked and clean", async () => {
    const parts = makeForm();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl: routedFetch({ onGet: () => jsonResponse({ revision: "1" }), onPut: () => jsonResponse({ revision: "2" }) }), ...fakeTimers() });
    await saver.load();
    const event = { defaultPrevented: false, preventDefault: vi.fn() };
    saver.onSubmit(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(saver.state.sending).toBe(true);
  });

  it("warns before unload only while text is unsaved", async () => {
    const parts = makeForm();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl: routedFetch({ onGet: () => jsonResponse({ revision: "1", body: "", formatting: "markdown" }), onPut: () => jsonResponse({ revision: "2" }) }), ...fakeTimers() });
    await saver.load();

    const clean = { preventDefault: vi.fn() };
    saver.onBeforeUnload(clean);
    expect(clean.preventDefault).not.toHaveBeenCalled();

    parts.field.value = "dirty";
    const dirty = { preventDefault: vi.fn() };
    saver.onBeforeUnload(dirty);
    expect(dirty.preventDefault).toHaveBeenCalled();
    expect(dirty.returnValue).toBe("");

    // Once sending, the navigation is intentional: no prompt.
    saver.setSending(true);
    const afterSend = { preventDefault: vi.fn() };
    saver.onBeforeUnload(afterSend);
    expect(afterSend.preventDefault).not.toHaveBeenCalled();
  });

  it("discarding clears the field and emits draftdiscarded", async () => {
    const parts = makeForm({ body: "to be discarded", revision: "2" });
    const fetchImpl = routedFetch({
      onGet: () => jsonResponse({ revision: "2", body: "to be discarded", formatting: "markdown" }),
      onPut: () => jsonResponse({ revision: "3" }),
    });
    const saver = createDraftAutoSaver({ ...parts, fetchImpl, ...fakeTimers() });
    await saver.load();
    const discarded = vi.fn();
    parts.form.addEventListener("draftdiscarded", discarded);
    await saver.save(true);

    expect(discarded).toHaveBeenCalled();
    expect(parts.field.value).toBe("");
    expect(parts.status.textContent).toMatch(/discarded/i);
  });

  // attachments.js adds and removes these fields.
  function attach(form, id) {
    form.insertAdjacentHTML("beforeend", `<input type="checkbox" name="draft_attachment" value="${id}" checked>`);
    form.dispatchEvent(new Event("attachmentschange"));
  }

  async function bound(parts, draft) {
    const fetchImpl = routedFetch({ onGet: () => jsonResponse(draft), onPut: () => jsonResponse({ revision: "2" }) });
    const timers = fakeTimers();
    const saver = createDraftAutoSaver({ ...parts, fetchImpl, ...timers });
    saver.bind();
    await vi.waitFor(() => expect(saver.state.initialized).toBe(true));
    const puts = () => fetchImpl.mock.calls.filter(([, options]) => options?.method === "PUT").map(([, options]) => JSON.parse(options.body));
    return { saver, timers, puts };
  }

  it("saves uploaded files with the draft, also without any text", async () => {
    const parts = makeForm();
    const { saver, timers, puts } = await bound(parts, { revision: "1", body: "", formatting: "markdown" });
    attach(parts.form, "file-1");
    timers.runAll();
    await vi.waitFor(() => expect(parts.revision.value).toBe("2"));
    expect(puts()).toEqual([{ revision: "1", body: "", formatting: "markdown", attachment_ids: ["file-1"], discard: false }]);
    expect(saver.snapshot()).toBe(saver.state.saved);
  });

  it("does not save again when the restored files are unchanged", async () => {
    const parts = makeForm({ body: "text" });
    attach(parts.form, "file-1");
    const { timers } = await bound(parts, { revision: "1", body: "text", formatting: "markdown", attachment_ids: ["file-1"] });
    parts.form.dispatchEvent(new Event("attachmentschange"));
    expect(timers.pending).toEqual([]);
  });

  it("warns before unload and in the status while a file is not uploaded", async () => {
    const parts = makeForm();
    const { saver } = await bound(parts, { revision: "1", body: "", formatting: "markdown" });
    const input = document.createElement("input");
    input.type = "file";
    Object.defineProperty(input, "files", { value: [new File(["x"], "a.txt")] });
    parts.form.append(input);
    const event = { preventDefault: vi.fn() };
    saver.onBeforeUnload(event);
    expect(event.preventDefault).toHaveBeenCalled();
    await saver.save(false);
    expect(parts.status.textContent).toBe("Saved, except for files that are not uploaded.");
  });

  it("discards the files too, even if an upload finishes meanwhile", async () => {
    const parts = makeForm({ body: "text" });
    const { saver, puts } = await bound(parts, { revision: "1", body: "text", formatting: "markdown" });
    const discarded = vi.fn();
    parts.form.addEventListener("draftdiscarded", discarded);
    const saving = saver.save(true);
    attach(parts.form, "late-file");
    await saving;
    expect(puts()[0].attachment_ids).toEqual([]);
    expect(discarded).toHaveBeenCalled();
    expect(parts.field.value).toBe("");
  });

  describe("before leaving", () => {
    const draft = { revision: "1", body: "", formatting: "markdown" };

    it("has nothing to do without changes", async () => {
      const { saver, puts } = await bound(makeForm(), draft);
      expect(await saver.flush()).toBe(true);
      expect(puts()).toEqual([]);
    });

    it("saves right away instead of after the typing delay", async () => {
      const parts = makeForm();
      const { saver, puts } = await bound(parts, draft);
      parts.field.value = "Hello";
      expect(await saver.flush()).toBe(true);
      expect(puts().map((put) => put.body)).toEqual(["Hello"]);
    });

    it("also saves what was typed during a save that is running", async () => {
      const parts = makeForm();
      const { saver, puts } = await bound(parts, draft);
      parts.field.value = "Hello";
      saver.save(false);
      parts.field.value = "Hello Ann";
      expect(await saver.flush()).toBe(true);
      expect(puts().map((put) => put.body)).toEqual(["Hello", "Hello Ann"]);
    });

    it("waits for an upload that is running", async () => {
      const parts = makeForm();
      const { saver, puts } = await bound(parts, draft);
      parts.form.insertAdjacentHTML("beforeend", "<span data-uploading></span>");
      let done = false;
      const flushing = saver.flush().finally(() => (done = true));
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(done).toBe(false);
      parts.form.querySelector("[data-uploading]").remove();
      attach(parts.form, "file-1");
      expect(await flushing).toBe(true);
      expect(puts().at(-1).attachment_ids).toEqual(["file-1"]);
    });

    it("reports a file that was not uploaded", async () => {
      const parts = makeForm();
      const { saver } = await bound(parts, draft);
      const input = document.createElement("input");
      input.type = "file";
      Object.defineProperty(input, "files", { value: [new File(["x"], "a.txt")] });
      parts.form.append(input);
      expect(await saver.flush()).toBe(false);
    });

    it.each([
      ["a conflict", () => jsonResponse({}, 409), true],
      ["no connection", () => Promise.reject(new TypeError("offline")), false],
    ])("reports %s, and offers to save by hand only when that can help", async (_, onPut, hidden) => {
      const parts = makeForm();
      const button = parts.form.querySelector("[data-save-draft]");
      const saver = createDraftAutoSaver({ ...parts, fetchImpl: routedFetch({ onGet: () => jsonResponse(draft), onPut }), ...fakeTimers() });
      saver.bind();
      await vi.waitFor(() => expect(saver.state.initialized).toBe(true));
      parts.field.value = "Hello";
      expect(await saver.flush()).toBe(false);
      expect(button.hidden).toBe(hidden);
      expect(parts.field.value).toBe("Hello");
    });

    it("does not save a reply that is being sent, and does again when that failed", async () => {
      const parts = makeForm({ body: "Hello" });
      const { saver, timers, puts } = await bound(parts, draft);
      saver.onSubmit(new Event("submit"));
      expect(await saver.flush()).toBe(true);
      expect(puts()).toEqual([]);
      parts.form.dispatchEvent(new Event("submitfailed"));
      timers.runAll();
      await vi.waitFor(() => expect(puts().map((put) => put.body)).toEqual(["Hello"]));
    });
  });
});
