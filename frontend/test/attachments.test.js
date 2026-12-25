import { beforeEach, describe, expect, it, vi } from "vitest";
import { formatSize, setupReplyAttachments } from "../src/attachments.js";
import { setupReply } from "../src/reply.js";
import { replyDock } from "./helpers.js";

// jsdom has no DataTransfer; browsers use it to build a FileList.
class FakeDataTransfer {
  constructor() {
    this.files = [];
    this.items = { add: (file) => this.files.push(file) };
  }
}

// Uploads stay busy unless a test finishes them.
function setup({ saved = "", fetchImpl = () => new Promise(() => {}) } = {}) {
  document.body.innerHTML = `
    <section class="reply-dock" data-reply>${replyDock(`
      <form class="reply-form" data-draft-url="/threads/t1/draft">
        <textarea name="body_text" required>Hello</textarea>
        <div data-attachment-field>
          <span data-attachment-status></span>
          <input type="file" name="attachment" multiple data-max-bytes="100">
          <ul data-attachment-list hidden>${saved}</ul>
          <template><li><span class="attachment-thumb"></span><a class="attachment-name"></a><span class="attachment-sub"></span><button type="button"></button></li></template>
        </div>
        <button type="button" data-save-draft>Save draft</button>
        <button type="submit">Send</button>
      </form>`)}
    </section>`;
  const form = document.querySelector("form");
  const input = form.querySelector("input[type=file]");
  Object.defineProperty(input, "files", { value: [], writable: true });
  setupReply();
  setupReplyAttachments(document, fetchImpl);
  const submitted = vi.fn((event) => event.preventDefault());
  form.addEventListener("submit", submitted);
  return {
    form,
    input,
    submitted,
    list: form.querySelector("ul"),
    status: form.querySelector("[data-attachment-status]"),
    send: form.querySelector("[type=submit]"),
  };
}

// jsdom also cannot read blobs, so files are given a readable slice.
function file(name, size = 10) {
  const created = new File(["x".repeat(size)], name, { lastModified: 1 });
  created.slice = () => ({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)) });
  return created;
}

// Like a real picker: the new selection replaces what the input held.
function pick(input, ...files) {
  input.files = files;
  input.dispatchEvent(new Event("change"));
}

// Listeners on window outlive a test, so each drag event only reaches the current form.
function drag(type, target, files, { folders = [], types = ["Files"] } = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  event.dataTransfer = {
    types,
    files,
    items: files.map((f) => ({ kind: "file", webkitGetAsEntry: () => ({ isDirectory: folders.includes(f) }) })),
  };
  target.dispatchEvent(event);
  return event;
}

const names = (input) => Array.from(input.files, (f) => f.name);
const remove = (list, name) => list.querySelector(`[aria-label="Remove ${name}"]`).click();

function pressSend(form) {
  form
    .querySelector("textarea")
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
}

describe("reply attachments", () => {
  const uploaded = (form) => new FormData(form).getAll("draft_attachment");
  const respond = (id, ok = true) => Promise.resolve({ ok, json: () => Promise.resolve({ id }) });

  beforeEach(() => {
    vi.stubGlobal("DataTransfer", FakeDataTransfer);
  });

  it("adds and removes files over several steps", () => {
    const { input, list } = setup();
    expect(list.hidden).toBe(true);
    pick(input, file("one.txt"));
    pick(input, file("two.txt"));
    expect(names(input)).toEqual(["one.txt", "two.txt"]);
    remove(list, "one.txt");
    expect(names(input)).toEqual(["two.txt"]);
    pick(input, file("three.txt"), file("four.txt"));
    expect(names(input)).toEqual(["two.txt", "three.txt", "four.txt"]);
    expect(list.hidden).toBe(false);
    expect(list.children.length).toBe(3);
  });

  it("keeps different files that share a name and size", async () => {
    const { input } = setup();
    pick(input, file("data.txt"));
    pick(input, file("data.txt"));
    await new Promise((resolve) => setTimeout(resolve));
    expect(names(input)).toEqual(["data.txt", "data.txt"]);
  });

  it("drops an unreadable old version when the file is picked again", async () => {
    const { input } = setup();
    const stale = file("report.txt");
    stale.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("NotReadableError")) });
    pick(input, stale, file("other.txt"));
    const edited = file("report.txt", 20);
    pick(input, edited);
    await vi.waitFor(() => expect(names(input)).toEqual(["other.txt", "report.txt"]));
    expect(input.files[1]).toBe(edited);
  });

  it("takes over a selection restored by back navigation", () => {
    const { input, list } = setup();
    input.files = [file("one.txt")];
    window.dispatchEvent(new Event("pageshow"));
    window.dispatchEvent(new Event("pageshow"));
    expect(list.children.length).toBe(1);
    pick(input, file("two.txt"));
    expect(names(input)).toEqual(["one.txt", "two.txt"]);
  });

  it("blocks sending an empty file", () => {
    const { input, list, submitted, send } = setup();
    pick(input, file("one.txt"), file("empty.txt", 0));
    expect(input.validationMessage).toContain("empty.txt");
    send.click();
    expect(submitted).not.toHaveBeenCalled();
    remove(list, "empty.txt");
    expect(input.validationMessage).toBe("");
  });

  it("moves focus to a neighbouring button, then to the input", () => {
    const { input, list } = setup();
    pick(input, file("one.txt"), file("two.txt"));
    remove(list, "two.txt");
    expect(document.activeElement.getAttribute("aria-label")).toBe("Remove one.txt");
    remove(list, "one.txt");
    expect(document.activeElement).toBe(input);
    expect(list.hidden).toBe(true);
  });

  it("shows the total next to the picker, and errors in its place", () => {
    const { input, status, list } = setup();
    expect(status.textContent).toBe("Up to 100 B in total");
    pick(input, file("one.txt", 30));
    expect(status.textContent).toBe("1 file, 30 B of 100 B");
    pick(input, file("two.txt", 80));
    expect(status.textContent).toContain("110 B together");
    remove(list, "two.txt");
    expect(status.textContent).toBe("1 file, 30 B of 100 B");
  });

  it("describes files in plain words", () => {
    const { input, list } = setup();
    pick(input, file("offer.docx"), file("README"));
    const labels = Array.from(list.querySelectorAll(".attachment-sub"), (el) => el.textContent);
    expect(labels).toEqual(["DOCX file · Uploading…", "File · Uploading…"]);
    expect([1024, 482113, 1.5 * 1024 * 1024, 20 * 1024 * 1024].map(formatSize)).toEqual(["1 KB", "471 KB", "1.5 MB", "20 MB"]);
  });

  it("adds files dropped anywhere on the reply", () => {
    const { form, input } = setup();
    pick(input, file("one.txt"));
    const editor = form.querySelector("textarea");
    const card = document.querySelector("[data-reply]");
    expect(drag("dragover", editor, []).defaultPrevented).toBe(true);
    expect(card.hasAttribute("data-dropping")).toBe(true);
    expect(drag("drop", editor, [file("two.txt"), file("three.txt")]).defaultPrevented).toBe(true);
    expect(card.hasAttribute("data-dropping")).toBe(false);
    expect(names(input)).toEqual(["one.txt", "two.txt", "three.txt"]);
  });

  it("ignores files dropped beside the card without leaving the page", () => {
    const { input } = setup();
    expect(drag("drop", document.body, [file("one.txt")]).defaultPrevented).toBe(true);
    expect(names(input)).toEqual([]);
  });

  it("leaves dragged text to the editor", () => {
    const { form } = setup();
    expect(drag("dragover", form, [], { types: ["text/plain"] }).defaultPrevented).toBe(false);
    expect(drag("drop", form, [], { types: ["text/plain"] }).defaultPrevented).toBe(false);
  });

  it("skips dropped folders and says so", async () => {
    const { form, input, status } = setup({ fetchImpl: () => respond("id-1") });
    const folder = file("Contracts");
    drag("drop", form, [folder, file("one.txt")], { folders: [folder] });
    expect(names(input)).toEqual(["one.txt"]);
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-1"]));
    expect(status.textContent).toContain("Folders can’t be attached");
  });

  it("clears the files when the draft is discarded", () => {
    const { form, input, list } = setup();
    pick(input, file("one.txt"));
    form.dispatchEvent(new Event("draftdiscarded"));
    expect(names(input)).toEqual([]);
    expect(list.hidden).toBe(true);
  });

  it("renders file names as text", () => {
    const { input, list } = setup();
    pick(input, file("<img src=x>.txt"));
    expect(list.querySelector("img")).toBeNull();
    expect(list.textContent).toContain("<img src=x>.txt");
  });

  it("blocks sending while the files together exceed the limit", () => {
    const { form, input, list, submitted, send } = setup();
    pick(input, file("one.txt", 60));
    pick(input, file("two.txt", 41));
    expect(input.validationMessage).toContain("the limit is 100 B");
    send.click();
    pressSend(form);
    expect(submitted).not.toHaveBeenCalled();
    remove(list, "two.txt");
    expect(input.validationMessage).toBe("");
    pressSend(form);
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  const savedCard = (id, name, size) =>
    `<li data-size="${size}"><input type="checkbox" name="draft_attachment" value="${id}" checked><a class="attachment-name" href="/x">${name}</a><span class="attachment-sub">Text file</span><button type="button" aria-label="Remove ${name}"></button></li>`;

  it("uploads added files and then submits their ids instead of the files", async () => {
    const answers = [];
    const fetchImpl = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
    const { form, input, list, status } = setup({ fetchImpl });
    pick(input, file("one.txt"), file("two.txt"));
    expect(fetchImpl.mock.calls.map(([url, options]) => [url, options.method, options.body.get("attachment").name])).toEqual([
      ["/threads/t1/draft/attachments", "POST", "one.txt"],
      ["/threads/t1/draft/attachments", "POST", "two.txt"],
    ]);
    answers[1](respond("id-2"));
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-2"]));
    expect(names(input)).toEqual(["one.txt"]);
    answers[0](respond("id-1"));
    // In the order of the list, not of the uploads.
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-1", "id-2"]));
    expect(names(input)).toEqual([]);
    expect(list.querySelector("a").getAttribute("href")).toBe("/threads/t1/draft/attachments/id-1");
    expect(status.textContent).toBe("2 files, 20 B of 100 B");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps a file that could not be uploaded for the submit, and retries with Save draft", async () => {
    const fetchImpl = vi.fn(() => respond("", false));
    const { form, input, list, status } = setup({ fetchImpl });
    pick(input, file("one.txt"));
    await vi.waitFor(() => expect(status.textContent).toContain("Save the draft to try again"));
    expect(names(input)).toEqual(["one.txt"]);
    expect(list.textContent).toContain("Not saved in the draft");
    expect(input.validationMessage).toBe("");
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    fetchImpl.mockImplementation(() => respond("id-1"));
    form.querySelector("[data-save-draft]").click();
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-1"]));
    expect(names(input)).toEqual([]);
  });

  it("does not bring back a file that was removed during its upload", async () => {
    let answer;
    const { form, input, list } = setup({ fetchImpl: () => new Promise((resolve) => (answer = resolve)) });
    pick(input, file("one.txt"));
    remove(list, "one.txt");
    answer(respond("id-1"));
    await new Promise((resolve) => setTimeout(resolve));
    expect(uploaded(form)).toEqual([]);
    expect(list.children.length).toBe(0);
  });

  it("takes over the files of a restored draft", () => {
    const fetchImpl = vi.fn(() => new Promise(() => {}));
    const { form, input, list, status } = setup({ fetchImpl, saved: savedCard("id-1", "old.txt", 60) + savedCard("id-2", "other.txt", 5) });
    expect(list.hidden).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(status.textContent).toBe("2 files, 65 B of 100 B");

    // They count towards the limit; nothing is uploaded while it is exceeded.
    pick(input, file("new.txt", 50));
    expect(input.validationMessage).toContain("the limit is 100 B");
    expect(fetchImpl).not.toHaveBeenCalled();
    remove(list, "old.txt");
    expect(uploaded(form)).toEqual(["id-2"]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // A selection that the browser restores is added to them.
    window.dispatchEvent(new Event("pageshow"));
    expect(list.children.length).toBe(2);
  });

  it("replaces an uploaded file that was edited on disk and picked again", async () => {
    let id = 0;
    const { form, input, list } = setup({ fetchImpl: () => respond(`id-${++id}`) });
    const old = file("report.txt");
    pick(input, old);
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-1"]));
    old.slice = () => ({ arrayBuffer: () => Promise.reject(new Error("NotReadableError")) });
    pick(input, file("report.txt", 20));
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-2"]));
    expect(list.children.length).toBe(1);
  });

  it("keeps keyboard focus while uploads finish", async () => {
    let answer;
    const { form, input, list } = setup({ fetchImpl: () => new Promise((resolve) => (answer = resolve)) });
    pick(input, file("one.txt"));
    const button = list.querySelector("button");
    button.focus();
    const replaced = vi.spyOn(list, "replaceChildren");
    answer(respond("id-1"));
    await vi.waitFor(() => expect(uploaded(form)).toEqual(["id-1"]));
    expect(replaced).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button);
  });
});
