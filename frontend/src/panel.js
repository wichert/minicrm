/* The open thread. Its scripts are set up for every thread that is opened, and cleaned
   up when it makes way: `signal` ends every listener on window and document. */

import { setupReplyAttachments } from "./attachments.js";
import { askConfirm, setupAutoSubmit, setupMessageToggle } from "./chrome.js";
import { setupDraftForms } from "./draft.js";
import { setupEmailFrames } from "./frames.js";
import { setupReplyRecipients } from "./recipients.js";
import { setupReplySheet } from "./reply.js";
import { threadPanel } from "./workspace.js";

let mounted = null;
let drafts = [];

export function mountPanel(panel = threadPanel()) {
  unmountPanel();
  if (!panel) {
    return;
  }
  mounted = new AbortController();
  const { signal } = mounted;
  // editor.js is a separate bundle. It goes before the draft, because it may correct the
  // formatting that the draft compares with what is saved.
  document.dispatchEvent(new CustomEvent("minicrm:mount", { detail: { root: panel, signal } }));
  drafts = setupDraftForms(panel, signal);
  setupAutoSubmit(panel);
  setupEmailFrames(panel, signal);
  setupMessageToggle(panel);
  setupReplySheet(panel, signal);
  setupReplyAttachments(panel, undefined, signal);
  setupReplyRecipients(panel);
}

export function unmountPanel() {
  mounted?.abort();
  mounted = null;
  drafts = [];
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
