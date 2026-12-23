import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupReplyAttachments } from "../src/attachments.js";
import { setupReplySheet } from "../src/reply.js";

// jsdom has no DataTransfer; browsers use it to build a FileList.
class FakeDataTransfer {
  constructor() {
    this.files = [];
    this.items = { add: (file) => this.files.push(file) };
  }
}

function setup() {
  document.body.innerHTML = `
    <button class="reply-sticky-bar"></button>
    <section class="reply-card">
      <form class="reply-form">
        <textarea name="body_text" required>Hello</textarea>
        <ul data-attachment-list hidden></ul>
        <input type="file" name="attachment" multiple data-max-bytes="100" data-max-label="100 B">
        <button type="submit">Send</button>
      </form>
    </section>`;
  const form = document.querySelector("form");
  const input = form.querySelector("input[type=file]");
  Object.defineProperty(input, "files", { value: [], writable: true });
  setupReplySheet();
  setupReplyAttachments();
  const submitted = vi.fn((event) => event.preventDefault());
  form.addEventListener("submit", submitted);
  return { form, input, submitted, list: form.querySelector("ul"), send: form.querySelector("[type=submit]") };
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

const names = (input) => Array.from(input.files, (f) => f.name);
const remove = (list, name) => list.querySelector(`[aria-label="Remove ${name}"]`).click();

function pressSend(form) {
  form
    .querySelector("textarea")
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
}

describe("reply attachments", () => {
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
    expect(input.validationMessage).toContain("at most 100 B in total");
    send.click();
    pressSend(form);
    expect(submitted).not.toHaveBeenCalled();
    remove(list, "two.txt");
    expect(input.validationMessage).toBe("");
    pressSend(form);
    expect(submitted).toHaveBeenCalledTimes(1);
  });
});
