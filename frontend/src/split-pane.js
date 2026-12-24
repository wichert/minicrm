/* Keeps the scroll position of the list when another thread opens beside it. */

const splitListScrollKey = "minicrm:split-list-scroll:";

function splitListScrollStorageKey(win = window) {
  // Key on the filter query only; the thread id lives in the path, so switching
  // threads within the same queue keeps the same key.
  return splitListScrollKey + (win.location.search || "");
}

export function saveListScroll(doc = document, win = window) {
  const pane = doc.querySelector("[data-view=thread] [data-list-scroll]");
  if (!pane) {
    return;
  }
  try {
    win.sessionStorage.setItem(splitListScrollStorageKey(win), String(pane.scrollTop || 0));
  } catch {
    // Private mode or a full quota: scroll restore is a nicety, never fatal.
  }
}

export function restoreListScroll(doc = document, win = window) {
  const pane = doc.querySelector("[data-view=thread] [data-list-scroll]");
  if (!pane) {
    return;
  }
  // Staging rather than writing scrollTop directly: the pane may still be
  // display:none (narrow viewport), and a hidden element cannot be scrolled. The
  // staged value is consumed in setupSplitListScroll once the pane is visible.
  try {
    const saved = win.sessionStorage.getItem(splitListScrollStorageKey(win));
    if (saved !== null) {
      win.sessionStorage.removeItem(splitListScrollStorageKey(win));
      pane.setAttribute("data-restore-scroll", saved);
    }
  } catch {
    // Ignore storage failures.
  }
}

export function setupSplitListScroll(doc = document, win = window) {
  const pane = doc.querySelector("[data-view=thread] [data-list-scroll]");
  if (!pane) {
    return;
  }
  // Persist before leaving for a thread, and whenever the tab is hidden.
  pane.addEventListener("click", (event) => {
    if (event.target.closest("a[href]")) {
      saveListScroll(doc, win);
    }
  });
  win.addEventListener("pagehide", () => saveListScroll(doc, win));

  // Restore the remembered offset once the pane is actually visible. A load that
  // happens while the pane is hidden (narrow) leaves the flag set so a later
  // resize to wide — the matchMedia change branch — can consume it.
  function consumeRestoreFlag() {
    const pending = pane.getAttribute("data-restore-scroll");
    if (pending !== null && pane.offsetParent !== null) {
      pane.removeAttribute("data-restore-scroll");
      pane.scrollTop = Number(pending) || 0;
    }
  }
  if (win.matchMedia) {
    const scrollQuery = win.matchMedia("(min-width: 1280px)");
    if (scrollQuery.matches) {
      consumeRestoreFlag();
    } else {
      const onScrollQueryChange = (event) => {
        if (event.matches) {
          consumeRestoreFlag();
        }
      };
      if (typeof scrollQuery.addEventListener === "function") {
        scrollQuery.addEventListener("change", onScrollQueryChange);
      } else if (typeof scrollQuery.addListener === "function") {
        scrollQuery.addListener(onScrollQueryChange);
      }
    }
  }
}
