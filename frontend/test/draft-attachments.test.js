import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupReplyAttachments } from "../src/attachments.js";
import { createDraftAutoSaver } from "../src/draft.js";

/* The attachment list and the draft autosave only share the form: its fields and
   events. These tests run both on one form, like the page does. */

class FakeDataTransfer {
  constructor() {
    this.files = [];
    this.items = { add: (file) => this.files.push(file) };
  }
}

const json = (body) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });

async function setup() {
  document.body.innerHTML = `
    <form data-draft-url="/threads/t1/draft">
      <textarea name="body_text"></textarea>
      <input type="hidden" name="body_formatting">
      <input type="hidden" name="draft_revision" value="r0">
      <div data-attachment-field>
        <span data-attachment-status></span>
        <input type="file" data-max-bytes="100">
        <ul data-attachment-list></ul>
        <template><li><span class="attachment-thumb"></span><a class="attachment-name"></a><span class="attachment-sub"></span><button type="button"></button></li></template>
      </div>
      <button type="button" data-save-draft></button>
      <button type="button" data-discard-draft></button>
      <span data-draft-status></span>
    </form>`;
  const form = document.querySelector("form");
  const input = form.querySelector("input[type=file]");
  Object.defineProperty(input, "files", { value: [], writable: true });
  const puts = [];
  const saver = createDraftAutoSaver({
    form,
    field: form.querySelector("textarea"),
    revision: form.querySelector("[name=draft_revision]"),
    status: form.querySelector("[data-draft-status]"),
    formatting: form.querySelector("[name=body_formatting]"),
    delayMs: 60000, // Files must not wait for the typing delay.
    fetchImpl: (url, options) => {
      if (options.method !== "PUT") {
        return json({ revision: "r0", body: "", formatting: "", attachment_ids: [] });
      }
      puts.push(JSON.parse(options.body));
      const revision = `r${puts.length}`;
      return new Promise((resolve) => setTimeout(() => resolve(json({ revision })), 15));
    },
  });
  saver.bind();
  let uploads = 0;
  // Finish one after the other, so that the second upload ends during the first save.
  setupReplyAttachments(document, () => {
    const id = `id-${++uploads}`;
    return new Promise((resolve) => setTimeout(() => resolve(json({ id })), uploads * 5));
  });
  await vi.waitFor(() => expect(saver.state.initialized).toBe(true));
  const pick = (...names) => {
    input.files = names.map((name) => new File(["x"], name));
    input.dispatchEvent(new Event("change"));
  };
  return { form, saver, puts, pick, ids: () => new FormData(form).getAll("draft_attachment") };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

describe("attachments in the draft", () => {
  beforeEach(() => vi.stubGlobal("DataTransfer", FakeDataTransfer));

  it("saves the draft when files are uploaded or removed", async () => {
    const { form, puts, pick } = await setup();
    await settle();
    expect(puts).toEqual([]); // Opening a thread does not create a draft.
    pick("one.txt", "two.txt");
    await vi.waitFor(() => expect(puts.at(-1)?.attachment_ids).toEqual(["id-1", "id-2"]));
    form.querySelector("li button").click();
    await vi.waitFor(() => expect(puts.at(-1).attachment_ids).toEqual(["id-2"]));
  });

  it("discards uploaded files for good", async () => {
    const { form, saver, puts, pick, ids } = await setup();
    pick("one.txt");
    await vi.waitFor(() => expect(puts.length).toBe(1));
    await settle();
    form.querySelector("[data-discard-draft]").click();
    await settle();
    expect(puts.at(-1)).toMatchObject({ discard: true, attachment_ids: [] });
    expect(puts.length).toBe(2);
    expect(ids()).toEqual([]);
    expect(saver.snapshot()).toBe(saver.state.saved);
    expect(form.querySelector("[data-draft-status]").textContent).toBe("Draft discarded.");
  });
});
