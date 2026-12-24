/* The line between the list and the open thread. Drag it, or use the arrow keys, to give
   the list more room; the browser remembers the width. Double-click goes back to normal.
   It is only there when both fit next to each other; see threads.css. */

import { workspace } from "./workspace.js";

const KEY = "minicrm-list-width";
const NORMAL = 400;
const MIN = 320;
const STEP = 16;

// The thread keeps at least 800px, which its buttons need.
const max = () => Math.max(MIN, Math.min(560, window.innerWidth - 800));
const fit = (width) => Math.round(Math.min(max(), Math.max(MIN, width)));

function stored() {
  try {
    return Number.parseInt(window.localStorage.getItem(KEY), 10) || NORMAL;
  } catch {
    return NORMAL; // Storage can be unavailable.
  }
}

function store(width) {
  try {
    if (width === NORMAL) {
      window.localStorage.removeItem(KEY);
    } else {
      window.localStorage.setItem(KEY, String(width));
    }
  } catch {
    // Then the width only lasts until the page is loaded again.
  }
}

export function setupDivider() {
  const divider = document.querySelector("[data-divider]");
  if (!divider) {
    return;
  }
  let wanted = stored(); // Can be more than fits now, for when the window grows.
  let width = NORMAL;

  function show(next) {
    width = fit(next);
    document.documentElement.style.setProperty("--ws-list-width", `${width}px`);
    divider.setAttribute("aria-valuemin", MIN);
    divider.setAttribute("aria-valuemax", max());
    divider.setAttribute("aria-valuenow", width);
    divider.setAttribute("aria-valuetext", `${width} pixels`);
  }

  function choose(next) {
    show(next);
    wanted = width;
    store(width);
  }

  let grip = null; // Where on the divider the pointer went down.
  const stop = () => {
    if (grip !== null) {
      grip = null;
      delete workspace().dataset.resizing;
      if (width !== fit(wanted)) {
        choose(width); // Not after a click, because more can be wanted than fits now.
      }
    }
  };
  divider.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) {
      return;
    }
    // Also keeps the pointer while it is over an email, which is a page of its own.
    divider.setPointerCapture?.(event.pointerId);
    grip = event.clientX - width;
    workspace().dataset.resizing = "";
  });
  divider.addEventListener("pointermove", (event) => {
    if (grip !== null) {
      show(event.clientX - grip);
    }
  });
  divider.addEventListener("pointerup", stop);
  divider.addEventListener("pointercancel", stop);
  divider.addEventListener("dblclick", () => choose(NORMAL));
  divider.addEventListener("keydown", (event) => {
    const next = { ArrowLeft: width - STEP, ArrowRight: width + STEP, Home: MIN, End: max() }[event.key];
    if (next !== undefined && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      choose(next);
    }
  });
  window.addEventListener("resize", () => show(wanted));
  show(wanted);
}
