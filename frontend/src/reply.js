/* The reply: opening and closing it, and sending with Cmd/Ctrl+Enter.

   Next to the list the reply is a bar below the messages, and on a phone it fills the
   screen. In between, the form is always there and there is nothing to open or close. */

import { isPhone, sideBySide } from "./workspace.js";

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

// The button says what it opens: a new reply, or the draft that is there already. A phone
// has no room for the second half.
function describe(reply) {
  const label = reply.querySelector("[data-reply-label]");
  const text = reply.querySelector("textarea[name=body_text]").value.trim().replace(/\s+/g, " ").slice(0, 110);
  const files = reply.querySelector("input[name=draft_attachment]:checked");
  const rest = document.createElement("span");
  rest.className = "wide-only";
  if (text) {
    rest.textContent = `: ${text}`;
  } else if (!files) {
    rest.textContent = ` to ${label.dataset.replyTo}`;
  }
  label.replaceChildren(text || files ? "Continue draft" : "Reply", rest);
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

/* On a phone the open reply has its own entry in the browser's history, so that Back closes
   the reply instead of the thread. Only when route.js is there to handle Back. */
let usesHistory = false;
let hasEntry = false;
let leaving = null; // While the browser goes back from that entry.

const atEntry = () => Boolean(window.history.state?.reply);

function addEntry() {
  if (usesHistory && isPhone()) {
    hasEntry = true;
    if (!atEntry()) {
      window.history.pushState({ ...window.history.state, reply: true }, "");
    }
  }
}

export function openReply({ focus = true } = {}) {
  const reply = dock(document);
  if (!reply || reply.closest("[aria-busy=true]")) {
    return; // Another thread is on its way, and this reply would disappear with the old one.
  }
  setOpen(reply, true);
  addEntry();
  if (focus) {
    focusEditor(reply);
  }
}

function hideReply() {
  const reply = dock(document);
  hasEntry = false;
  if (!reply) {
    return;
  }
  setOpen(reply, false);
  describe(reply);
  reply.querySelector("[data-open-reply]").focus({ preventScroll: true });
}

export function closeReply() {
  if (hasEntry && atEntry()) {
    leaveReplyEntry(); // followReply() does the rest.
  } else {
    hideReply();
  }
}

// After Back or Forward: shows the reply if that is what this entry of the history is for.
export function followReply() {
  usesHistory = true;
  const open = dock(document)?.hasAttribute("data-reply-open");
  if (atEntry()) {
    if (!open && isPhone()) {
      openReply();
    }
  } else if (open && hasEntry) {
    hideReply();
  } else {
    hasEntry = false;
  }
}

// When Back closed something that was on top of the reply, the reply gets its entry back.
export function restoreReplyEntry() {
  if (hasEntry && dock(document)?.hasAttribute("data-reply-open")) {
    addEntry();
  }
}

/* Goes back from the entry of the reply to that of its thread. The browser does that later,
   so this returns a promise, or null when there is nothing to leave. */
export function leaveReplyEntry() {
  if (!leaving && atEntry()) {
    leaving = new Promise((resolve) => {
      const done = () => {
        leaving = null;
        resolve();
      };
      window.addEventListener("popstate", done, { once: true });
    });
    window.history.back();
  }
  return leaving;
}

/* Turning a phone, or making the window wider or narrower, can lead to a layout where the
   reply can be closed. Someone who is writing goes on in the open reply. */
function followLayout(reply, signal) {
  const change = () => {
    const writing = reply.querySelector(".reply-card").contains(document.activeElement);
    if (!isPhone() && !sideBySide()) {
      if (writing) {
        // Here the reply is below the messages, which can be far down the page. The browser
        // scrolls as well while a phone turns, and the keyboard leaves only the top free.
        const field = document.activeElement;
        setTimeout(() => {
          if (field === document.activeElement) {
            field.scrollIntoView({ block: "start" });
          }
        }, 500);
      }
      return;
    }
    if (writing || reply.hasAttribute("data-reply-open")) {
      openReply({ focus: !writing });
    } else {
      describe(reply);
    }
  };
  ["(max-width: 768px)", "(min-width: 1280px)"].forEach((query) => {
    window.matchMedia?.(query).addEventListener?.("change", change, { signal });
  });
}

// The keyboard of a phone covers the page without making it smaller.
function fitAboveKeyboard(reply, signal) {
  const view = window.visualViewport;
  if (!view) {
    return;
  }
  const fit = () => {
    if (view.scale === 1) {
      reply.style.setProperty("--reply-top", `${Math.round(view.offsetTop)}px`);
      reply.style.setProperty("--reply-height", `${Math.round(view.height)}px`);
      // The bars of the browser take less than this, and every keyboard more.
      reply.toggleAttribute("data-above-keyboard", window.innerHeight - view.height > 150);
    }
  };
  view.addEventListener("resize", fit, { signal });
  view.addEventListener("scroll", fit, { signal });
  fit();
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
  if (reply.hasAttribute("data-reply-open")) {
    addEntry();
  }
  signal?.addEventListener("abort", () => document.body.removeAttribute("data-reply-open"));

  fitAboveKeyboard(reply, signal);
  followLayout(reply, signal);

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
