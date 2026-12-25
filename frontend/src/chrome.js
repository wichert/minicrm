/* Page chrome: filter fallbacks, confirmations, flash dismissal, message
   and message expansion. */

// Without htmx these selects would be inert: fall back to a plain form submit so
// the filter still applies. With htmx present the library owns the change
// (hx-get/hx-include in the markup), so binding here would double-fire.
export function setupFilterAutoSubmit() {
  if (window.htmx) {
    return;
  }
  document.querySelectorAll("[data-filter-select]").forEach((el) => {
    el.addEventListener("change", () => {
      if (el.form) {
        el.form.submit();
      }
    });
  });
}

// requestSubmit() sends the submit event, so that route.js can keep the page.
export function setupAutoSubmit(root = document, signal) {
  root.querySelectorAll("[data-auto-submit]").forEach((el) => {
    el.addEventListener("change", () => el.form?.requestSubmit(), { signal });
  });
}

// On the document, because notices come and go without a page load.
export function setupFlashDismiss() {
  document.addEventListener("click", (event) => {
    if (event.target.closest("[data-flash-dismiss]")) {
      event.target.closest(".flash")?.remove();
    }
  });
}

/* Shows a notice in the place of the server's own; flash.html has the same markup.
   link is an optional {href, text}. */
export function showNotice({ kind = "success", message, link }) {
  const flash = document.createElement("div");
  flash.className = `flash flash-${kind}`;
  flash.setAttribute("role", kind === "error" ? "alert" : "status");
  const text = document.createElement("span");
  text.textContent = message;
  flash.append(text);
  if (link) {
    const anchor = document.createElement("a");
    anchor.href = link.href;
    anchor.textContent = link.text;
    text.append(" ", anchor);
  }
  const dismiss = document.createElement("button");
  dismiss.type = "button";
  dismiss.className = "flash-dismiss";
  dismiss.dataset.flashDismiss = "";
  dismiss.setAttribute("aria-label", "Dismiss notice");
  dismiss.textContent = "×";
  flash.append(dismiss);
  document.getElementById("flash-region")?.replaceChildren(flash);
}

// There may be unsent text on the page, so leaving it is up to the operator. Loading this
// address again goes through the sign-in and comes back here.
export function showSessionExpired() {
  showNotice({
    kind: "error",
    message: "Your session has expired.",
    link: { href: window.location.pathname + window.location.search, text: "Sign in again" },
  });
}

export function setupMessageToggle(root = document, signal) {
  root.querySelectorAll("[data-toggle-messages]").forEach((button) => {
    button.addEventListener("click", () => {
      const expand = button.getAttribute("aria-pressed") !== "true";
      root.querySelectorAll("details.message").forEach((d) => {
        d.open = expand;
      });
      button.setAttribute("aria-pressed", expand ? "true" : "false");
      button.textContent = expand ? "Collapse older" : "Expand all";
      if (!expand) {
        const all = root.querySelectorAll("details.message");
        if (all.length) {
          all[all.length - 1].open = true;
        }
      }
    }, { signal });
  });
}

// The message of an error that the server sent as a page or in the place of a thread.
export const errorText = (page) => page.querySelector(".error-page p:not(.error-code)")?.textContent || "";

// Closes the dialogs that are open; for a question that counts as "no". Tells whether there
// were any.
export function dismissDialogs() {
  const open = document.querySelectorAll("dialog[open]");
  open.forEach((dialog) => dialog.close());
  return open.length > 0;
}

let asking = null; // The answer to the question on screen, until the dialog says it closed.

/* Asks a question in the page's dialog and resolves to the answer. Closing the dialog in
   any way counts as "no", and so does a browser without <dialog>. A dialog tells only later
   that it closed, so the next question waits for that: otherwise it would get the answer to
   the one before it. */
export async function askConfirm({ message, accept = "Confirm", cancel = "Cancel" }) {
  const dialog = document.getElementById("confirm-dialog");
  if (!dialog || typeof dialog.showModal !== "function") {
    return false;
  }
  while (asking) {
    if (dialog.open) {
      dialog.close();
    }
    await asking;
  }
  dialog.querySelector("[data-confirm-message]").textContent = message;
  dialog.querySelector("[data-confirm-accept]").textContent = accept;
  dialog.querySelector("[data-confirm-cancel]").textContent = cancel;
  dialog.returnValue = "";
  asking = new Promise((resolve) => {
    dialog.addEventListener(
      "close",
      () => {
        asking = null;
        resolve(dialog.returnValue === "accept");
      },
      { once: true }
    );
  });
  dialog.showModal();
  return asking;
}

/* Confirm consequential actions in an accessible in-page dialog. When <dialog> is
   unavailable the form keeps its native submit path and submits directly.

   The listener is on the document because list refreshes and opening a thread replace the
   forms: a listener on the forms themselves would be lost, and the action would then run
   without asking. It captures so that it runs before any handler on the form.

   getBulkForm() is injected because the bulk bar is replaced by list swaps; the
   handler must compare against the live node, not a stale one. */
export function setupConfirmDialog(getBulkForm) {
  const dialog = document.getElementById("confirm-dialog");
  if (!dialog || typeof dialog.showModal !== "function") {
    return;
  }
  document.addEventListener(
    "submit",
    async (event) => {
      const form = event.target;
      if (!form.matches("form[data-confirm]") || event.defaultPrevented || form.dataset.confirmed === "true") {
        return;
      }
      const bulkForm = getBulkForm();
      if (bulkForm && form === bulkForm && event.submitter && !event.submitter.hasAttribute("data-confirm-submit")) {
        return;
      }
      const trigger = event.submitter || form.querySelector("button[type=submit]") || document.activeElement;
      event.preventDefault();
      event.stopPropagation();
      if (trigger && (trigger.disabled || trigger.getAttribute("aria-disabled") === "true")) {
        return;
      }
      const accepted = await askConfirm({
        message: (trigger && trigger.getAttribute("data-confirm")) || form.getAttribute("data-confirm"),
        accept: (trigger && trigger.getAttribute("data-confirm-action")) || form.getAttribute("data-confirm-action") || undefined,
      });
      if (!accepted) {
        trigger?.focus();
        return;
      }
      if (!form.isConnected) {
        showNotice({ kind: "error", message: "The page changed in the meantime, so nothing was done. Please try again." });
        return;
      }
      form.dataset.confirmed = "true";
      if (typeof form.requestSubmit === "function") {
        form.requestSubmit(trigger);
      } else {
        form.submit();
      }
      delete form.dataset.confirmed;
    },
    true
  );

  dialog.querySelector("[data-confirm-cancel]").addEventListener("click", () => dialog.close());
  dialog.querySelector("[data-confirm-accept]").addEventListener("click", (event) => {
    event.preventDefault(); // The button would also close the question that comes after this one.
    dialog.close("accept");
  });
}
