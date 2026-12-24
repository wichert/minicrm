/* The open thread. Its scripts are set up for every thread that is opened, and cleaned
   up when it makes way: `signal` ends every listener on window and document. */

import { setupReplyAttachments } from "./attachments.js";
import { askConfirm, setupAutoSubmit, setupMessageToggle } from "./chrome.js";
import { setupDraftForms } from "./draft.js";
import { setupEmailFrames } from "./frames.js";
import { setupReplyRecipients } from "./recipients.js";
import { setupReply } from "./reply.js";
import { threadPanel } from "./workspace.js";

let mounted = null;
let drafts = [];
let messages = null; // The panel, and the HTML of its messages before any script changed it.

const part = (panel, name) => panel.querySelector(`[data-part="${name}"]`);

export function mountPanel(panel = threadPanel()) {
  unmountPanel();
  if (!panel) {
    return;
  }
  if (messages?.panel !== panel) {
    messages = { panel, html: part(panel, "messages")?.innerHTML };
  }
  mounted = new AbortController();
  const { signal } = mounted;
  // editor.js is a separate bundle. It goes before the draft, because it may correct the
  // formatting that the draft compares with what is saved.
  document.dispatchEvent(new CustomEvent("minicrm:mount", { detail: { root: panel, signal } }));
  drafts = setupDraftForms(panel, signal);
  setupAutoSubmit(panel, signal);
  setupEmailFrames(panel, signal);
  setupMessageToggle(panel, signal);
  setupReply(panel, signal);
  setupReplyAttachments(panel, undefined, signal);
  setupReplyRecipients(panel);
}

export function unmountPanel() {
  mounted?.abort();
  mounted = null;
  drafts = [];
}

// Who gets the reply is not part of the draft, so the server does not know what was chosen.
function keepRecipients(old, fresh) {
  const boxes = (reply) => Array.from(reply.querySelectorAll("input[type=checkbox][name=recipient]"));
  const chosen = new Map(boxes(old).map((box) => [box.value, box.checked]));
  boxes(fresh).forEach((box) => {
    box.checked = chosen.get(box.value) ?? box.checked;
  });
}

/* Brings the open thread up to date with a new answer about the same thread. The messages
   stay as they are when nothing changed in them, so they do not load again and nothing
   jumps. What was unfolded stays unfolded. */
export function updatePanel(panel, fresh, { keepReplyOpen = true } = {}) {
  const key = (details) => details.dataset.email || details.className;
  const unfolded = new Map(Array.from(panel.querySelectorAll("details"), (details) => [key(details), details.open]));
  const heights = new Map(Array.from(panel.querySelectorAll(".email-frame"), (frame) => [frame.src, frame.style.height]));
  const replyOpen = keepReplyOpen && part(panel, "reply")?.hasAttribute("data-reply-open");

  const freshMessages = part(fresh, "messages").innerHTML;
  ["head", "context", "activity", "reply", "messages"].forEach((name) => {
    if (name === "messages" && freshMessages === messages.html) {
      return;
    }
    const next = document.adoptNode(part(fresh, name));
    next.querySelectorAll("details").forEach((details) => {
      details.open = unfolded.get(key(details)) ?? details.open;
    });
    next.querySelectorAll(".email-frame").forEach((frame) => {
      frame.style.height = heights.get(frame.src) || "";
    });
    if (name === "reply" && next.matches("[data-reply]")) {
      if (keepReplyOpen && !next.hasAttribute("data-reply-open")) {
        keepRecipients(part(panel, name), next);
      }
      next.toggleAttribute("data-reply-open", replyOpen || next.hasAttribute("data-reply-open"));
    }
    part(panel, name).replaceWith(next);
  });
  messages.html = freshMessages;
}

/* Saves the reply before the thread makes way. Resolves to false when it could not be
   saved and the operator wants to stay. */
export async function leavePanel() {
  const saved = await Promise.all(drafts.map((draft) => draft.flush()));
  return (
    saved.every(Boolean) ||
    askConfirm({
      message: "Your reply is not saved completely. If you leave now, the unsaved part is lost.",
      accept: "Leave without saving",
      cancel: "Stay",
    })
  );
}

// Tells whether the draft was saved while this thread was open, so its row is out of date.
export const draftWasSaved = () => drafts.some((draft) => draft.state.wasSaved);
