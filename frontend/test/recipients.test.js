import { describe, expect, it, vi } from "vitest";
import { setupReplyRecipients } from "../src/recipients.js";
import { setupReply } from "../src/reply.js";
import { replyDock } from "./helpers.js";

function setup() {
  document.body.innerHTML = `
    <section class="reply-dock" data-reply>${replyDock(`
      <form class="reply-form">
        <input type="checkbox" name="recipient" value="ann@client.com">
        <input type="checkbox" name="recipient" value="bob@client.com" checked>
        <textarea name="body_text" required>Hello</textarea>
        <button type="submit">Send</button>
      </form>`)}
    </section>`;
  const form = document.querySelector("form");
  setupReply();
  setupReplyRecipients();
  const submitted = vi.fn((event) => event.preventDefault());
  form.addEventListener("submit", submitted);
  return { form, submitted, boxes: form.querySelectorAll("[type=checkbox]") };
}

function pressSend(form) {
  form
    .querySelector("textarea")
    .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }));
}

describe("reply recipients", () => {
  it("accepts any single selected recipient", () => {
    const { form, submitted } = setup();
    form.querySelector("[type=submit]").click();
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it("blocks sending without recipients and recovers when one is selected", () => {
    const { form, boxes, submitted } = setup();
    boxes[1].click();
    expect(boxes[0].validationMessage).toBe("Select at least one recipient.");
    form.querySelector("[type=submit]").click();
    pressSend(form);
    expect(submitted).not.toHaveBeenCalled();
    boxes[0].click();
    pressSend(form);
    expect(submitted).toHaveBeenCalledTimes(1);
  });
});
