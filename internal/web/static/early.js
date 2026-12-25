/* Runs before the page is painted, so that the layout does not change while it loads.
   app.js does the rest, once the page is there. */

document.documentElement.classList.add("js");

// The width of the thread list; see frontend/src/divider.js.
try {
  const width = Number.parseInt(localStorage.getItem("minicrm-list-width"), 10);
  if (width >= 320 && width <= 560) {
    document.documentElement.style.setProperty("--ws-list-width", `${width}px`);
  }
} catch {
  // Storage can be unavailable; then the list has its normal width.
}
