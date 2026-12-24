/* The phone layout: phone.css shows other parts of the same page, and this module connects
   the buttons that only phones have. What they do is in the forms and links that wide
   screens show, so there is nothing here that knows about threads or filters itself. */

import { openMenu, openSelectMenu } from "./menu.js";
import { currentBulkForm, startSelecting, stopSelecting, toggleAllRows } from "./selection.js";
import { isPhone, threadPanel, workspace } from "./workspace.js";

const filterForm = () => document.getElementById("inbox-filters");
const filterSelects = () => Array.from(filterForm()?.elements || []).filter((field) => field.tagName === "SELECT");
const isDefault = (select) => !select.value || select.value === "newest";
const press = (root, selector) => root.querySelector(selector)?.click();

/* ---------- The large title ---------- */

// The two limits differ, so that the title does not flicker around one of them.
const SHRINK_ABOVE = 48;
const GROW_BELOW = 24;

/* On an iPhone the title is large at the top of the page and shrinks into the header after
   scrolling; phone.css has the movement. The room for the large title never changes while
   scrolling, because that would move the list under the finger. */
function sizeTitle() {
  const page = document.documentElement;
  const small = page.hasAttribute("data-scrolled");
  if (window.scrollY > SHRINK_ABOVE || (small && window.scrollY >= GROW_BELOW)) {
    page.setAttribute("data-scrolled", "");
  } else {
    page.removeAttribute("data-scrolled");
  }
}

// The search needs no room for a large title. A list that was scrolled does not move by that.
function keepListInPlace(change) {
  const list = document.querySelector("[data-inbox-results]");
  const before = list.getBoundingClientRect().top;
  change();
  if (window.scrollY > 0) {
    window.scrollBy(0, list.getBoundingClientRect().top - before);
  }
}

/* ---------- Search and filters ---------- */

function openSearch() {
  keepListInPlace(() => {
    document.body.dataset.searching = "";
  });
  const field = filterForm().elements.q;
  field.focus();
  field.select();
}

function closeSearch() {
  const field = filterForm().elements.q;
  const searched = field.defaultValue !== "";
  field.value = "";
  keepListInPlace(() => {
    delete document.body.dataset.searching;
  });
  if (searched) {
    filterForm().requestSubmit();
  }
  document.querySelector("[data-open-search]").focus();
}

// The selects are in the bar on wide screens, and in a sheet while it is open.
function openFilters() {
  const sheet = document.querySelector("[data-filter-sheet]");
  const fields = document.querySelector("[data-filter-fields]");
  sheet.querySelector("[data-filter-slot]").append(fields);
  sheet.addEventListener("close", () => filterForm().append(fields), { once: true });
  sheet.showModal();
}

// Shows what the list was made with. Called after every change of the list.
export function showFilters() {
  const line = document.querySelector("[data-filter-line]");
  if (!line) {
    return;
  }
  const active = filterSelects().filter((select) => !isDefault(select));
  line.hidden = active.length === 0;
  line.querySelector("[data-filter-summary]").textContent = active.map((select) => select.selectedOptions[0].text).join(" · ");
  const field = filterForm().elements.q;
  if (document.activeElement !== field) {
    document.body.toggleAttribute("data-searching", field.value !== "");
  }
  const count = document.getElementById("inbox-results-count")?.textContent;
  document.querySelector("[data-filter-sheet] [data-close-sheet]").textContent = `Show ${count || "threads"}`;
}

function clearFilters() {
  filterSelects().forEach((select) => {
    select.selectedIndex = 0;
  });
  filterForm().requestSubmit();
  // The button is in the line that disappears.
  document.querySelector(document.body.hasAttribute("data-searching") ? "[data-close-search]" : "[data-open-filter]").focus();
}

// On a narrow phone the tabs scroll sideways, and a new list puts them back at the start.
const showCurrentTab = () =>
  document.querySelector(".tabs-main [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });

/* ---------- Menus ---------- */

function openAppMenu(anchor) {
  const navbar = document.querySelector(".navbar");
  const items = Array.from(navbar.querySelectorAll(".nav-links a:not([aria-current])"), (link) => ({
    label: link.textContent,
    action: () => link.click(),
  }));
  if (currentBulkForm()) {
    items.unshift({ label: "Select threads", action: startSelecting });
  }
  items.push({ label: "Log out", action: () => press(navbar, "form button") });
  openMenu({ title: navbar.querySelector(".navbar-user-name").textContent, items, anchor });
}

function openThreadMenu(anchor) {
  const panel = threadPanel();
  const items = [];
  panel.querySelectorAll(".thread-actions form").forEach((form) => {
    const select = form.querySelector("select");
    const before = select?.value;
    const button = form.querySelector("button[type=submit]");
    if (select) {
      items.push({
        label: "Assign to…",
        note: select.selectedOptions[0]?.text,
        action: () =>
          openSelectMenu({
            title: "Assign to",
            select,
            anchor,
            choose: () => {
              if (select.value !== before) {
                select.dispatchEvent(new Event("change", { bubbles: true }));
              }
            },
          }),
      });
    } else if (form.elements.status?.value !== "completed") {
      items.push({ label: button.textContent, danger: button.matches(".btn-spam"), action: () => button.click() });
    }
  });
  const toggle = panel.querySelector("[data-toggle-messages]");
  if (toggle) {
    items.push({ label: `${toggle.textContent} messages`, action: () => toggle.click() });
  }
  if (!items.length) {
    items.push({ label: "No actions for this thread", disabled: true });
  }
  items.sort((a, b) => Boolean(a.danger) - Boolean(b.danger));
  openMenu({ title: "Thread actions", items, anchor });
}

function openTabsMenu(details) {
  openMenu({
    title: "Show",
    anchor: details,
    items: Array.from(details.querySelectorAll(".tab-more-item"), (link) => ({
      label: link.querySelector("span").textContent,
      note: link.querySelector(".count-pill").textContent,
      current: link.hasAttribute("aria-current"),
      action: () => link.click(),
    })),
  });
}

function openBulkAssignMenu(anchor) {
  const form = currentBulkForm();
  openSelectMenu({
    title: `Assign ${form.querySelector("[data-selected-count]").textContent} to`,
    select: form.querySelector("[data-bulk-assignee]"),
    anchor,
    choose: ({ value }) => {
      // The list, with this form in it, can be replaced while the menu is open.
      const live = currentBulkForm();
      if (live) {
        live.querySelector("[data-bulk-assignee]").value = value;
        press(live, "[data-bulk-action=assign]");
      }
    },
  });
}

const BUTTONS = {
  "[data-open-search]": openSearch,
  "[data-close-search]": closeSearch,
  "[data-open-filter]": openFilters,
  "[data-clear-filters]": clearFilters,
  "[data-open-menu]": openAppMenu,
  "[data-open-thread-menu]": openThreadMenu,
  "[data-bulk-assign-menu]": openBulkAssignMenu,
  "[data-stop-selecting]": stopSelecting,
  "[data-pick-all]": toggleAllRows,
  // The form in the bar at the top asks for confirmation and goes on to the next thread.
  "[data-complete-thread]": () => press(threadPanel(), '.thread-actions input[value="completed"] ~ button'),
};

export function setupPhone() {
  if (isPhone()) {
    showCurrentTab();
  }
  document.body.addEventListener("htmx:afterSettle", () => {
    if (isPhone() && workspace()?.dataset.view === "list") {
      showCurrentTab();
    }
  });
  document.addEventListener("click", (event) => {
    const more = event.target.closest(".tab-more > summary");
    if (more && isPhone()) {
      event.preventDefault(); // Instead of the popover, which does not fit.
      openTabsMenu(more.parentElement);
      return;
    }
    const button = event.target.closest("button");
    const selector = button && Object.keys(BUTTONS).find((candidate) => button.matches(candidate));
    if (selector) {
      BUTTONS[selector](button);
    }
  });
  // Only phones have a layout for sheets.
  window.matchMedia?.("(max-width: 768px)").addEventListener?.("change", (event) => {
    if (!event.matches) {
      document.querySelectorAll("dialog.sheet[open]").forEach((sheet) => sheet.close());
    }
  });
  window.addEventListener("scroll", sizeTitle, { passive: true });
  sizeTitle();
  showFilters();
}
