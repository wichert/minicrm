/* Draft autosave for the reply form.

   The draft is server-owned: every save carries the revision the client last
   saw, and a 409 means another session advanced it. That makes the conflict
   path the interesting one — the module must stop autosaving, keep the text on
   screen, block submit and warn the user, rather than overwriting someone
   else's edit. All state lives in this closure; the returned controller is what
   tests drive. */

export const AUTOSAVE_DELAY_MS = 3000;

const CONFLICT = "Draft changed in another session. Copy your text before reloading, and add new files again afterwards.";
const SAVED = "Saved";
const SAVED_PARTLY = "Saved, except for files that are not uploaded.";

export function createDraftAutoSaver({
  form,
  field,
  revision,
  status,
  formatting,
  fetchImpl = (...args) => window.fetch(...args),
  delayMs = AUTOSAVE_DELAY_MS,
  setTimeoutImpl = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutImpl = (id) => clearTimeout(id),
}) {
  const state = {
    saved: "",
    timer: undefined,
    saving: false,
    conflicted: false,
    sending: false,
    initialized: false,
    wasSaved: false,
    failed: false,
  };
  const saveButton = form.querySelector("[data-save-draft]");
  let opened = ""; // What the form held when it was set up.
  let busy = Promise.resolve(); // The request that is running.

  // attachments.js keeps these fields up to date; its file input holds what is not uploaded.
  const attachmentIds = () => Array.from(form.querySelectorAll("input[name=draft_attachment]:checked"), (input) => input.value);
  const hasUnsavedFiles = () => Boolean(form.querySelector("input[type=file]")?.files.length);
  const text = () => JSON.stringify([field.value, formatting.value]);
  const snapshot = () => JSON.stringify([field.value, formatting.value, attachmentIds()]);

  // The draft saves itself. Only when that went wrong there is something to do by hand.
  function offerSave() {
    if (saveButton) {
      saveButton.hidden = state.conflicted || !(state.failed || form.querySelector("[data-upload-failed]"));
    }
  }

  function schedule(delay) {
    clearTimeoutImpl(state.timer);
    state.timer = setTimeoutImpl(() => save(false), delay);
  }

  function conflict() {
    state.conflicted = true;
    status.textContent = CONFLICT;
    status.dataset.conflict = ""; // A phone gives this long text a place of its own.
  }

  function save(discard) {
    if (!state.initialized || state.saving || state.conflicted || state.sending) {
      return Promise.resolve();
    }
    const before = text();
    const value = discard ? "" : field.value;
    const format = discard ? "" : formatting.value;
    const attachments = discard ? [] : attachmentIds();
    state.saving = true;
    status.textContent = "Saving…";
    busy = Promise.resolve(
      fetchImpl(form.dataset.draftUrl, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: revision.value, body: value, formatting: format, attachment_ids: attachments, discard: discard }),
      })
    )
      .then((response) => {
        if (response.status === 409) {
          conflict();
          throw new Error(CONFLICT);
        }
        if (!response.ok) {
          throw new Error("Could not save draft.");
        }
        return response.json();
      })
      .then((draft) => {
        revision.value = draft.revision;
        state.saved = JSON.stringify([value, format, attachments]);
        state.wasSaved = true;
        state.failed = false;
        if (discard && text() === before) {
          field.value = "";
          formatting.value = "";
          form.dispatchEvent(new Event("draftdiscarded"));
        }
        if (discard) {
          status.textContent = "Draft discarded.";
        } else {
          status.textContent = hasUnsavedFiles() ? SAVED_PARTLY : SAVED;
        }
        if (snapshot() !== state.saved) {
          // A file whose upload finished during this save must not wait for the typing delay.
          schedule(String(attachmentIds()) === String(attachments) ? delayMs : 0);
        } else {
          clearTimeoutImpl(state.timer);
        }
      })
      .catch(() => {
        state.failed = true;
        status.textContent = state.conflicted ? CONFLICT : "Could not save draft.";
      })
      .finally(() => {
        state.saving = false;
        offerSave();
      });
    return busy;
  }

  function load() {
    busy = Promise.resolve(
      fetchImpl(form.dataset.draftUrl, { credentials: "same-origin" })
    )
      .then((response) => {
        if (!response.ok) {
          throw new Error("Could not check draft.");
        }
        return response.json();
      })
      .then((draft) => {
        if (draft.revision !== revision.value) {
          conflict();
        }
        state.saved = JSON.stringify(
          draft.discarded ? ["", "", []] : [draft.body || "", draft.formatting || "", draft.attachment_ids || []]
        );
        state.initialized = true;
        if (!state.conflicted && snapshot() !== state.saved) {
          schedule(delayMs);
        }
      })
      .catch(() => {
        status.textContent = "Could not check draft. Reload before sending.";
      });
    return busy;
  }

  // Saves what is not saved yet, after waiting for a save or an upload that is running.
  // Resolves to false when something cannot be saved.
  async function flush() {
    if (state.sending) {
      return true; // route.js waits for the answer first, so the server has the reply.
    }
    if (!state.initialized && snapshot() === opened && !hasUnsavedFiles()) {
      return true;
    }
    while (form.querySelector("[data-uploading]")) {
      await new Promise((resolve) => form.addEventListener("attachmentschange", resolve, { once: true }));
    }
    await busy;
    if (state.initialized && snapshot() !== state.saved) {
      clearTimeoutImpl(state.timer);
      await save(false);
    }
    return state.initialized && !state.conflicted && snapshot() === state.saved && !hasUnsavedFiles();
  }

  function changed() {
    schedule(delayMs);
  }

  // Also sent when the list is set up or an upload fails, which leaves the draft as it is.
  // Files are not edited further, so unlike typed text they are saved without a delay.
  function attachmentsChanged() {
    offerSave();
    if (state.initialized && snapshot() !== state.saved) {
      schedule(0);
    } else if (status.textContent === SAVED_PARTLY && !hasUnsavedFiles()) {
      status.textContent = SAVED;
    }
  }

  function onBeforeUnload(event) {
    if (!state.sending && (snapshot() !== state.saved || state.saving || hasUnsavedFiles())) {
      event.preventDefault();
      event.returnValue = "";
    }
  }

  function onSubmit(event) {
    if (event.defaultPrevented) {
      return;
    }
    if (!state.initialized || state.saving || state.conflicted) {
      event.preventDefault();
      status.textContent = state.conflicted
        ? CONFLICT
        : "Wait for the draft to finish checking or saving.";
      return;
    }
    state.sending = true;
  }

  // The reply is still here, so it needs its draft again.
  function submitFailed() {
    state.sending = false;
    if (state.initialized && snapshot() !== state.saved) {
      schedule(delayMs);
    }
  }

  function bind(signal) {
    opened = snapshot();
    field.addEventListener("input", changed);
    form.addEventListener("editorchange", changed);
    form.addEventListener("attachmentschange", attachmentsChanged);
    form.addEventListener("submitfailed", submitFailed);
    if (saveButton) {
      saveButton.addEventListener("click", () => {
        clearTimeoutImpl(state.timer);
        save(false);
      });
    }
    const discardButton = form.querySelector("[data-discard-draft]");
    if (discardButton) {
      discardButton.addEventListener("click", () => {
        clearTimeoutImpl(state.timer);
        save(true);
      });
    }
    form.addEventListener("submit", onSubmit);
    window.addEventListener("beforeunload", onBeforeUnload, { signal });
    signal?.addEventListener("abort", () => clearTimeoutImpl(state.timer));
    load();
  }

  return {
    state,
    bind,
    load,
    changed,
    save,
    flush,
    schedule,
    snapshot,
    onBeforeUnload,
    onSubmit,
    setSending: (value) => {
      state.sending = value;
    },
  };
}

export function setupDraftForms(root = document, signal) {
  return Array.from(root.querySelectorAll("form[data-draft-url]")).map((form) => {
    const saver = createDraftAutoSaver({
      form,
      field: form.querySelector("textarea[name=body_text]"),
      revision: form.querySelector("input[name=draft_revision]"),
      status: form.querySelector("[data-draft-status]"),
      formatting: form.querySelector("input[name=body_formatting]"),
    });
    saver.bind(signal);
    return saver;
  });
}
