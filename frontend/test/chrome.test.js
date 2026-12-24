import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupConfirmDialog } from "../src/chrome.js";

/* A list refresh replaces the forms on the page. Destructive actions must keep
   asking for confirmation afterwards. */

const region = `
  <form class="row" data-confirm="Complete it?" data-confirm-action="Complete"><button type="submit">Complete</button></form>
  <form id="bulk" data-confirm="Spam them?">
    <button type="submit" data-bulk-action="assign">Assign</button>
    <button type="submit" data-bulk-action="spam" data-confirm-submit data-confirm="Spam 2?">Spam</button>
  </form>
  <form class="plain"><button type="submit">Start</button></form>`;

let dialog;
let bubbled;
let listeners;

function submit(selector, submitter) {
  const form = document.querySelector(selector);
  const event = new Event("submit", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "submitter", { value: submitter ? form.querySelector(submitter) : form.querySelector("button") });
  form.dispatchEvent(event);
  return event;
}

beforeEach(() => {
  // The module listens on the document, so remove its listeners between tests.
  listeners = [];
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((...args) => {
    listeners.push(args);
    add(...args);
  });
  document.body.innerHTML = `<div id="list">${region}</div>
    <dialog id="confirm-dialog"><p data-confirm-message></p><button data-confirm-cancel></button><button data-confirm-accept></button></dialog>`;
  dialog = document.getElementById("confirm-dialog");
  dialog.showModal = vi.fn();
  dialog.close = vi.fn();
  bubbled = vi.fn();
  document.getElementById("list").addEventListener("submit", bubbled);
  setupConfirmDialog(() => document.getElementById("bulk"));
});

afterEach(() => {
  vi.restoreAllMocks();
  listeners.forEach((args) => document.removeEventListener(...args));
  document.body.innerHTML = "";
});

describe("setupConfirmDialog", () => {
  it("asks before and after the list was replaced", () => {
    expect(submit("form.row").defaultPrevented).toBe(true);
    document.getElementById("list").innerHTML = region;
    expect(submit("form.row").defaultPrevented).toBe(true);
    expect(submit("#bulk", "[data-bulk-action=spam]").defaultPrevented).toBe(true);
    expect(dialog.showModal).toHaveBeenCalledTimes(3);
    expect(dialog.querySelector("[data-confirm-message]").textContent).toBe("Spam 2?");
    expect(bubbled).not.toHaveBeenCalled();
  });

  it("does not ask for actions without a confirmation", () => {
    expect(submit("form.plain").defaultPrevented).toBe(false);
    expect(submit("#bulk", "[data-bulk-action=assign]").defaultPrevented).toBe(false);
    expect(dialog.showModal).not.toHaveBeenCalled();
  });

  it("submits the form once accepted", async () => {
    const form = document.querySelector("form.row");
    form.requestSubmit = vi.fn(() => expect(submit("form.row").defaultPrevented).toBe(false));
    submit("form.row");
    dialog.querySelector("[data-confirm-accept]").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(form.requestSubmit).toHaveBeenCalledTimes(1);
    expect(submit("form.row").defaultPrevented).toBe(true);
  });
});
