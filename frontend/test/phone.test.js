import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupSheets } from "../src/menu.js";
import { setupPhone, showFilters } from "../src/phone.js";
import { setupBulkForm } from "../src/selection.js";
import { A, fakeDialog, page, settled } from "./helpers.js";

/* On a phone, menus and sheets stand in for the controls that wide screens show. They must
   use those same controls. */

const toolbar = `
  <nav class="navbar"><ul class="nav-links"><li><a href="/threads" aria-current="page">Threads</a></li><li><a href="/settings">Settings</a></li></ul>
    <span class="navbar-user-name">Ann</span><form action="/auth/logout"><button>Log out</button></form></nav>
  <button data-open-search></button><button data-open-filter></button><button data-open-menu></button>
  <button data-stop-selecting></button><strong data-pick-count></strong><button data-pick-all></button>`;
const filters = `
  <form class="filter-inline" id="inbox-filters"><input type="hidden" name="status" value=""><input type="search" name="q">
    <button type="button" data-close-search></button>
    <div data-filter-fields>
      <select name="assignee" form="inbox-filters"><option value="">Anyone</option><option value="me">Assigned to me</option></select>
      <select name="sort" form="inbox-filters"><option value="newest">Newest</option><option value="longest_waiting">Longest waiting</option></select>
    </div></form>
  <div data-filter-line hidden><span data-filter-summary></span><button data-clear-filters></button></div>
  <dialog class="sheet" data-filter-sheet><div data-filter-slot></div><button data-close-sheet></button></dialog>
  <p id="inbox-results-count">5 threads</p>`;
const bulk = `
  <form id="bulk-spam-form"><span data-selected-count></span><button type="button" data-bulk-assign-menu></button>
    <select data-bulk-assignee><option value="">Choose</option><option value="7">Bob</option></select>
    <button type="submit" data-bulk-action="assign"></button></form>`;
const head = `
  <button data-open-thread-menu></button>
  <div class="thread-actions">
    <form id="assign"><select name="assignee_id"><option value="" disabled>Unassigned</option><option value="1" selected>Ann</option><option value="2">Bob</option></select></form>
    <form id="spam"><input type="hidden" name="status" value="spam"><button type="submit" class="btn-spam">Mark as spam</button></form>
    <form id="start"><input type="hidden" name="status" value="in_progress"><button type="submit">Start working</button></form>
    <form id="done"><input type="hidden" name="status" value="completed"><button type="submit">Mark complete</button></form>
  </div>`;

const $ = (selector) => document.querySelector(selector);
const menu = () => Array.from(document.querySelectorAll("#menu-sheet button"), (item) => item.textContent);
const choose = (text) => Array.from(document.querySelectorAll("#menu-sheet button")).find((item) => item.textContent.startsWith(text)).click();
let submitted;

function start(options) {
  page(options);
  $(".filter-inline").outerHTML = filters;
  document.body.insertAdjacentHTML("afterbegin", toolbar);
  document.body.insertAdjacentHTML("beforeend", '<dialog id="menu-sheet" class="sheet"><h2></h2><div data-menu-items></div></dialog>');
  $("[data-inbox-results]").insertAdjacentHTML("afterbegin", bulk);
  document.querySelectorAll("dialog").forEach(fakeDialog);
  setupBulkForm();
  showFilters();
}

let widthChanged;
window.matchMedia = (query) => ({
  matches: query.includes("max-width: 768px"),
  addEventListener: (type, listener) => {
    widthChanged = listener;
  },
});
page();
setupSheets();
setupPhone();
document.addEventListener("submit", (event) => {
  event.preventDefault();
  submitted.push(event.target.id || event.target.getAttribute("action"));
});

beforeEach(() => {
  submitted = [];
});

afterEach(async () => {
  await settled(); // Close events that are on their way.
});

describe("the menus", () => {
  it("offers what the navigation has, and selecting", () => {
    start();
    $("[data-open-menu]").click();
    expect($("#menu-sheet h2").textContent).toBe("Ann");
    expect(menu()).toEqual(["Select threads", "Settings", "Log out"]);
    choose("Log out");
    expect(submitted).toEqual(["/auth/logout"]);
    expect($("#menu-sheet").open).toBe(false);
  });

  it("offers the actions of the thread, with spam last", () => {
    start({ open: A, parts: { head } });
    $("[data-open-thread-menu]").click();
    expect(menu()).toEqual(["Assign to… Ann", "Start working", "Mark as spam"]);
    choose("Mark as spam");
    expect(submitted).toEqual(["spam"]);
  });

  it("assigns with the select of the thread", () => {
    start({ open: A, parts: { head } });
    const changed = vi.fn();
    $("#assign select").addEventListener("change", changed);
    $("[data-open-thread-menu]").click();
    choose("Assign");
    expect(menu()).toEqual(["Ann", "Bob"]);
    expect($("#menu-sheet [aria-current]").textContent).toBe("Ann");
    choose("Bob");
    expect($("#assign select").value).toBe("2");
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the assignee stays the same", () => {
    start({ open: A, parts: { head } });
    const changed = vi.fn();
    $("#assign select").addEventListener("change", changed);
    $("[data-open-thread-menu]").click();
    choose("Assign");
    choose("Ann");
    expect(changed).not.toHaveBeenCalled();
  });

  it("closes when the window gets too wide for sheets", () => {
    start();
    $("[data-open-menu]").click();
    widthChanged({ matches: false });
    expect($("#menu-sheet").open).toBe(false);
  });

  it("closes with a tap beside it, but not with one on it", () => {
    start();
    $("[data-open-menu]").click();
    const sheet = $("#menu-sheet");
    sheet.getBoundingClientRect = () => ({ left: 0, right: 100, top: 50, bottom: 100 });
    sheet.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 60 }));
    expect(sheet.open).toBe(true);
    sheet.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 }));
    expect(sheet.open).toBe(false);
  });
});

describe("the filters", () => {
  it("moves the fields to the sheet and back, and they stay part of the form", async () => {
    start();
    $("[data-open-filter]").click();
    expect($("[data-filter-sheet] select[name=assignee]").form.id).toBe("inbox-filters");
    $("[data-close-sheet]").click();
    await settled();
    expect($("#inbox-filters [data-filter-fields]")).not.toBeNull();
  });

  it("says which filters are on, and clears them", () => {
    start();
    expect($("[data-filter-line]").hidden).toBe(true);
    $("[name=assignee]").value = "me";
    $("[name=sort]").value = "longest_waiting";
    showFilters();
    expect($("[data-filter-line]").hidden).toBe(false);
    expect($("[data-filter-summary]").textContent).toBe("Assigned to me · Longest waiting");
    expect($("[data-close-sheet]").textContent).toBe("Show 5 threads");
    $("[data-clear-filters]").click();
    expect([$("[name=assignee]").value, $("[name=sort]").value]).toEqual(["", "newest"]);
    expect(submitted).toContain("inbox-filters");
    expect(document.activeElement.hasAttribute("data-open-filter")).toBe(true);
  });

  it("only loads the list after Cancel when there was a search", () => {
    start();
    $("[data-open-search]").click();
    expect(document.activeElement.name).toBe("q");
    expect(document.body.hasAttribute("data-searching")).toBe(true);
    $("[data-close-search]").click();
    expect(document.body.hasAttribute("data-searching")).toBe(false);
    expect(submitted).toEqual([]);
  });
});

describe("selecting", () => {
  it("starts without a selection and lasts until the operator stops", () => {
    start();
    const selecting = () => $("[data-inbox-results]").hasAttribute("data-selection-mode");
    $("[data-open-menu]").click();
    choose("Select threads");
    expect(selecting()).toBe(true);
    expect(document.activeElement.hasAttribute("data-stop-selecting")).toBe(true);
    expect($("[data-bulk-assign-menu]").disabled).toBe(true);
    $("[data-pick-all]").click();
    expect([$("[data-pick-count]").textContent, $("[data-pick-all]").textContent]).toEqual(["3 selected", "Select none"]);
    $("[data-pick-all]").click();
    expect([$("[data-pick-count]").textContent, selecting()]).toEqual(["0 selected", true]);
    $("[data-stop-selecting]").click();
    expect(selecting()).toBe(false);
    expect(document.activeElement.hasAttribute("data-open-menu")).toBe(true);
  });

  it("assigns the selected threads", () => {
    start();
    $("[data-select-thread]").click();
    $("[data-bulk-assign-menu]").click();
    expect($("#menu-sheet h2").textContent).toBe("Assign 1 selected to");
    choose("Bob");
    expect($("[data-bulk-assignee]").value).toBe("7");
    expect(submitted).toEqual(["bulk-spam-form"]);
  });

  it("assigns with the form of a list that was replaced meanwhile", () => {
    start();
    $("[data-select-thread]").click();
    $("[data-bulk-assign-menu]").click();
    const old = $("[data-inbox-results]");
    old.replaceWith(old.cloneNode(true));
    $("[data-select-thread]").checked = true;
    setupBulkForm();
    choose("Bob");
    expect($("[data-bulk-assignee]").value).toBe("7");
    expect(submitted).toEqual(["bulk-spam-form"]);
  });
});

describe("the large title", () => {
  it("shrinks after scrolling, and grows again near the top", () => {
    const small = [0, 48, 49, 30, 24, 23, 40].map((y) => {
      window.scrollY = y;
      window.dispatchEvent(new Event("scroll"));
      return document.documentElement.hasAttribute("data-scrolled");
    });
    expect(small).toEqual([false, false, true, true, true, false, false]);
    window.scrollY = 0;
  });
});
