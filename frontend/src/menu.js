/* Sheets: what a phone shows over the page, such as menus and the filters.

   They are modal <dialog> elements, so the browser keeps the focus inside, makes the rest
   of the page inert and closes them with Escape (and with Back on Android). A menu is
   filled from controls that wide screens show directly, and clicks those, so every action
   exists only once. */

// Lets a tap beside a sheet close it.
export function setupSheets() {
  document.addEventListener("click", (event) => {
    const sheet = event.target.closest("dialog.sheet");
    if (!sheet) {
      return;
    }
    const { left, right, top, bottom } = sheet.getBoundingClientRect();
    const beside = event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
    // A click by the keyboard or a screen reader has no position.
    if (event.target.closest("[data-close-sheet]") || (event.target === sheet && beside)) {
      sheet.close();
    }
  });
}

/* Shows a menu. Items are {label, note, current, danger, disabled, action}. anchor is the
   button that opened it; some platforms show the menu next to it. */
export function openMenu({ title, items, anchor }) {
  const sheet = document.getElementById("menu-sheet");
  if (!sheet || typeof sheet.showModal !== "function") {
    return;
  }
  sheet.querySelector("h2").textContent = title;
  sheet.querySelector("[data-menu-items]").replaceChildren(
    ...items.map(({ label, note, current, danger, disabled, action }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = danger ? "menu-item menu-item-danger" : "menu-item";
      button.disabled = Boolean(disabled);
      if (current) {
        button.setAttribute("aria-current", "true");
      }
      const text = document.createElement("span");
      text.textContent = label;
      button.append(text);
      if (note) {
        const detail = document.createElement("span");
        detail.className = "menu-note";
        detail.textContent = note;
        button.append(" ", detail);
      }
      button.addEventListener("click", () => {
        sheet.close(); // First, because the action may open another menu or a question.
        action?.();
      });
      return button;
    })
  );
  const place = anchor?.getBoundingClientRect();
  if (place) {
    sheet.style.setProperty("--anchor-top", `${Math.round(place.top)}px`);
    sheet.style.setProperty("--anchor-bottom", `${Math.round(place.bottom)}px`);
    sheet.dataset.from = place.top > window.innerHeight / 2 ? "below" : "above";
  }
  if (!sheet.open) {
    sheet.showModal();
  }
  sheet.scrollTop = 0;
}

// A menu with the options of a select. choose() runs after the select has its new value.
export function openSelectMenu({ title, select, anchor, choose }) {
  openMenu({
    title,
    anchor,
    items: Array.from(select.options)
      .filter((option) => option.value)
      .map((option) => ({
        label: option.text,
        current: option.selected,
        action: () => {
          select.value = option.value;
          choose(select);
        },
      })),
  });
}
