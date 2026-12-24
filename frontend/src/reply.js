/* The reply: opening and closing it, and sending with Cmd/Ctrl+Enter.

   Next to the list the reply is a bar below the messages, and on a phone it fills the
   screen. In between, the form is always there and there is nothing to open or close. */

const dock = (root) => root.querySelector("[data-reply]");

// The button that closes the reply only shows where the reply can be closed.
export function replyIsOpen(root = document) {
  const reply = dock(root);
  return (
    Boolean(reply?.hasAttribute("data-reply-open")) &&
    window.getComputedStyle(reply.querySelector("[data-close-reply]")).display !== "none"
  );
}

function setOpen(reply, open) {
  reply.toggleAttribute("data-reply-open", open);
  reply.querySelector("[data-open-reply]").setAttribute("aria-expanded", String(open));
  document.body.toggleAttribute("data-reply-open", open);
}

// The button says what it opens: a new reply, or the draft that is there already.
function describe(reply) {
  const label = reply.querySelector("[data-reply-label]");
  const text = reply.querySelector("textarea[name=body_text]").value.trim().replace(/\s+/g, " ").slice(0, 110);
  const files = reply.querySelector("input[name=draft_attachment]:checked");
  label.textContent = text ? `Continue draft: ${text}` : files ? "Continue draft" : label.dataset.emptyLabel;
}

function focusEditor(reply) {
  const field = reply.querySelector("textarea[name=body_text]");
  const editor = reply.querySelector("[data-editor]:not([hidden]) [contenteditable=true]");
  if (field.hidden && editor) {
    editor.focus();
    const selection = window.getSelection();
    selection.selectAllChildren(editor);
    selection.collapseToEnd();
  } else {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }
}

export function openReply({ focus = true } = {}) {
  const reply = dock(document);
  if (!reply) {
    return;
  }
  setOpen(reply, true);
  if (focus) {
    focusEditor(reply);
  }
}

export function closeReply() {
  const reply = dock(document);
  if (!reply) {
    return;
  }
  setOpen(reply, false);
  describe(reply);
  reply.querySelector("[data-open-reply]").focus({ preventScroll: true });
}

export function setupReply(root = document, signal) {
  const reply = dock(root);
  if (!reply) {
    return;
  }
  reply.querySelector("[data-open-reply]").addEventListener("click", () => openReply());
  reply.querySelector("[data-close-reply]").addEventListener("click", closeReply);
  // The server opens the reply when it could not be sent.
  setOpen(reply, reply.hasAttribute("data-reply-open"));
  signal?.addEventListener("abort", () => document.body.removeAttribute("data-reply-open"));

  // Cmd/Ctrl+Enter sends from both the plain-text textarea and the rich-text
  // ProseMirror editor. Bound at form level because editor.js hides the textarea,
  // and preventDefault stops ProseMirror's own Mod-Enter block split.
  const form = reply.querySelector("form.reply-form");
  const button = form.querySelector("button[type=submit]");
  const field = form.querySelector("textarea[name=body_text]");
  let sending = false;
  // Only latch once the submit actually proceeds: the draft module's submit
  // listener may preventDefault (draft still saving/conflicted), and latching
  // there would leave Cmd/Ctrl+Enter dead until the next navigation.
  form.addEventListener("submit", (event) => {
    sending = !event.defaultPrevented;
  });
  form.addEventListener("submitfailed", () => {
    sending = false;
  });
  // Capture phase: ProseMirror binds its own Mod-Enter handler on the editor
  // element, which would run first and split the block. Capturing on the form lets
  // us claim the shortcut before the editor sees it.
  form.addEventListener(
    "keydown",
    (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation?.();
        // An invalid form never fires submit, so latching here would leave the
        // shortcut dead after the operator fixes the form.
        if (sending || button.disabled || !field.value.trim() || !form.reportValidity()) {
          return;
        }
        sending = true;
        button.click();
      }
    },
    true
  );
}
