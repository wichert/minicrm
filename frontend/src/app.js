/* MiniCRM progressive enhancement entry point.

   Everything here is optional polish: without JavaScript the app still works
   because every interaction is a plain form or link. The pieces are split by
   concern so the critical one — draft autosave with its conflict and unload
   guards — can be unit-tested in isolation (frontend/test/draft.test.js).

   The list swap itself is htmx's job (see inbox-refresh.js). */

import { currentBulkForm, setupBulkForm, setupLongPress } from "./selection.js";
import { setupRowLinks, setupRowMenus } from "./rows.js";
import { setupTabStrips, setupTabOverflowResize } from "./tabs.js";
import { setupInboxAutoRefresh, setupPullToRefresh } from "./inbox-refresh.js";
import { setupKeyboardNav } from "./keys.js";
import { setupDivider } from "./divider.js";
import { mountPanel } from "./panel.js";
import { listChanged, reloadThread, setupRoute, threadIsOpen } from "./route.js";
import { sideBySide } from "./workspace.js";
import { setupConfirmDialog, setupFilterAutoSubmit, setupFlashDismiss } from "./chrome.js";

document.addEventListener("DOMContentLoaded", () => {
  // Progressive enhancement flag: bulk-bar and selection-mode styling in app.css
  // is scoped under html.js so the no-JS experience stays as today.
  document.documentElement.classList.add("js");

  // Earlier versions let htmx store copies of the thread list here. They contain
  // customer data and outlive the session, so remove what is left of them.
  try {
    window.localStorage.removeItem("htmx-history-cache");
  } catch {
    // Storage can be unavailable; then there is nothing to remove either.
  }

  setupFilterAutoSubmit();
  setupTabStrips();
  setupTabOverflowResize();
  setupBulkForm();
  setupConfirmDialog(currentBulkForm);
  setupLongPress();
  setupFlashDismiss();
  setupRowLinks();
  setupRowMenus();
  mountPanel();
  const refresh = setupInboxAutoRefresh(listChanged);
  setupPullToRefresh({
    ...refresh,
    // Pull down on what is on screen: the thread, or the list.
    trigger: () => (threadIsOpen() && !sideBySide() ? reloadThread() : refresh.trigger()),
  });
  setupRoute();
  setupKeyboardNav();
  setupDivider();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {
        // Ignore registration errors in restricted or non-HTTPS dev contexts.
      });
    });
  }
});
