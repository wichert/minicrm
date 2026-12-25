import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { A, B, C, page, region } from "./helpers.js";
import { clearSelection, setupBulkForm } from "../src/selection.js";
import { pullTransform, setupInboxAutoRefresh, setupPullToRefresh } from "../src/inbox-refresh.js";

/* The pull gesture must never move the navbar. These tests pin the two pieces
   that make that true: the damped/capped transform helper, and the fact that
   setupPullToRefresh writes that transform to the content wrapper only, while
   leaving the indicator's position entirely to CSS paint space. */

describe("setupInboxAutoRefresh", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.htmx = {};
    document.body.innerHTML = `
      <form>
        <select name="account" hx-get="/threads/partial" hx-target="#inbox-results-region">
          <option value="">All accounts</option>
          <option value="support">Support</option>
        </select>
      </form>
      <div data-inbox-results id="inbox-results-region" hx-get="/threads/partial"></div>`;
  });

  afterEach(() => {
    delete window.htmx;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  function beforeRequest(elt) {
    const event = new CustomEvent("htmx:beforeRequest", {
      bubbles: true,
      cancelable: true,
      detail: { elt, target: document.querySelector("[data-inbox-results]") },
    });
    elt.dispatchEvent(event);
    return event;
  }

  it("allows a focused filter select's own htmx request", () => {
    setupInboxAutoRefresh();
    const select = document.querySelector("select[name=account]");
    select.focus();

    expect(beforeRequest(select).defaultPrevented).toBe(false);
  });

  it("still pauses polling while a filter select has focus", () => {
    setupInboxAutoRefresh();
    document.querySelector("select[name=account]").focus();

    expect(beforeRequest(document.querySelector("[data-inbox-results]")).defaultPrevented).toBe(true);
  });

  it("keeps unrelated pause guards for filter requests", () => {
    document.body.insertAdjacentHTML("beforeend", "<dialog open></dialog>");
    setupInboxAutoRefresh();
    const select = document.querySelector("select[name=account]");
    select.focus();

    expect(beforeRequest(select).defaultPrevented).toBe(true);
  });
});

it("reports a new list that could not be loaded, but not a refresh", () => {
  window.htmx = {};
  page();
  const changed = vi.fn();
  setupInboxAutoRefresh(changed);
  const target = document.querySelector("[data-inbox-results]");
  const tab = document.querySelector("a.thread-link");
  const fail = (elt) => {
    const detail = { elt, target };
    elt.dispatchEvent(new CustomEvent("htmx:beforeRequest", { bubbles: true, cancelable: true, detail }));
    elt.dispatchEvent(new CustomEvent("htmx:sendError", { bubbles: true, detail }));
  };
  fail(target);
  expect(changed).not.toHaveBeenCalled();
  fail(tab);
  expect(changed).toHaveBeenCalledWith({ failed: true });
  expect(document.querySelector("#flash-region [role=alert]")).not.toBeNull();
  delete window.htmx;
});

describe("after htmx replaced the list", () => {
  let swap;

  beforeEach(() => {
    vi.useFakeTimers();
    window.htmx = {};
    page();
    setupInboxAutoRefresh();
    // As htmx does it: `from` asks for the list, which then holds these threads.
    swap = (ids, from = document.querySelector("[data-inbox-results]"), during = () => {}) => {
      const target = document.querySelector("[data-inbox-results]");
      const detail = { elt: from, target };
      const request = new CustomEvent("htmx:beforeRequest", { bubbles: true, cancelable: true, detail });
      from.dispatchEvent(request);
      if (request.defaultPrevented) {
        return false;
      }
      during();
      target.dispatchEvent(new CustomEvent("htmx:beforeSwap", { bubbles: true, detail }));
      target.outerHTML = region(ids);
      document.querySelector("[data-inbox-results]").dispatchEvent(new CustomEvent("htmx:afterSwap", { bubbles: true, detail }));
      return true;
    };
  });

  afterEach(() => {
    delete window.htmx;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  const link = (id) => document.querySelector(`[data-thread-row="${id}"] a.thread-link`);

  it("refreshes while a row has the focus, and gives it back", () => {
    link(B).focus();
    link(B).closest("tr").setAttribute("data-last-open", "");
    expect(swap([C, B, A])).toBe(true);
    expect(document.activeElement).toBe(link(B));
    expect(document.querySelector("[data-last-open]").dataset.threadRow).toBe(B);
  });

  it("does not move the focus to another thread when the row is gone", () => {
    link(B).focus();
    swap([A, C]);
    expect(document.activeElement.id).toBe("main-content");
  });

  it("does not take the focus from where it went in the meantime", () => {
    link(B).focus();
    const search = document.querySelector("[name=q]");
    swap([A, B], undefined, () => search.focus());
    expect(document.activeElement).toBe(search);
  });

  it("keeps the focus on the tabs, which are replaced as well", () => {
    const markup = '<nav id="inbox-tabs"><div class="tabs-main"><a class="tab" href="/threads" aria-current="true">All</a></div></nav>';
    document.querySelector("[data-list]").insertAdjacentHTML("beforebegin", markup);
    const tabs = document.getElementById("inbox-tabs");
    tabs.querySelector("a").focus();
    swap([A, B], tabs.querySelector("a"));
    tabs.outerHTML = tabs.outerHTML;
    document.body.dispatchEvent(new CustomEvent("htmx:afterSettle"));
    expect(document.activeElement.className).toBe("tab");
  });

  it("goes by the selection at the moment of the swap", () => {
    const list = () => document.querySelector("[data-inbox-results]");
    const check = (id) => document.querySelector(`[data-select-thread][value="${id}"]`);
    document.querySelector("[data-list-scroll]").insertAdjacentHTML("afterend", '<form id="bulk-spam-form"><span data-selected-count></span></form>');
    setupBulkForm();
    const select = () => {
      check(B).checked = true;
      list().setAttribute("data-selection-mode", "true");
    };
    swap([A, B], undefined, select);
    expect([check(B).checked, list().dataset.selectionMode]).toEqual([true, "true"]);
    swap([A, B], document.querySelector(".filter-inline"), clearSelection);
    expect([check(B).checked, list().dataset.selectionMode]).toEqual([false, undefined]);
  });

  it("starts at the top of another list, and stays in place for a refresh", () => {
    const scroller = document.querySelector("[data-list-scroll]");
    scroller.scrollTop = 300;
    swap([A, B, C]);
    expect(scroller.scrollTop).toBe(300);
    swap([A, B, C], document.querySelector(".filter-inline"));
    expect(scroller.scrollTop).toBe(0);
  });
});

describe("the bulk selection", () => {
  it("restores the selection and reports the change once", () => {
    vi.useFakeTimers();
    window.htmx = {};
    page({ ids: [A, B] });
    const changed = vi.fn();
    setupInboxAutoRefresh(changed);
    const old = document.querySelector("[data-inbox-results]");
    old.querySelector(`[value="${B}"]`).checked = true;
    const detail = { elt: document.body, target: old };
    document.body.dispatchEvent(new CustomEvent("htmx:beforeRequest", { cancelable: true, detail }));
    document.body.dispatchEvent(new CustomEvent("htmx:beforeSwap", { detail }));
    old.outerHTML = region([B, C]);
    // htmx sends this from every new element, with the old one as detail.target.
    for (const element of [document.querySelector("[data-inbox-results]"), document.querySelector(".filter-inline")]) {
      element.dispatchEvent(new CustomEvent("htmx:afterSwap", { bubbles: true, detail }));
    }
    expect(changed).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-select-thread]:checked").value).toBe(B);
    delete window.htmx;
    vi.useRealTimers();
  });
});

describe("pullTransform", () => {
  it("applies 0.4 damping and caps the content shift at 120px", () => {
    expect(pullTransform(0)).toBe("translateY(0px)");
    expect(pullTransform(25)).toBe("translateY(10px)");
    expect(pullTransform(70)).toBe("translateY(28px)");
    expect(pullTransform(500)).toBe("translateY(120px)");
    expect(pullTransform(-10)).toBe("translateY(0px)");
  });
});

function touchEvent(type, clientY) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const touch = { clientY };
  Object.defineProperty(event, "touches", { value: type === "touchend" ? [] : [touch] });
  return event;
}

function contentTarget() {
  return document.querySelector("[data-pull-content]");
}

function dispatch(node, type, clientY) {
  node.dispatchEvent(touchEvent(type, clientY));
}

describe("setupPullToRefresh", () => {
  let originalOntouchstart;

  beforeEach(() => {
    document.body.innerHTML = `
      <header><nav class="navbar"></nav></header>
      <span class="pull-indicator" data-pull-indicator aria-hidden="true"></span>
      <main data-pull-content>
        <div data-inbox-results></div>
      </main>`;
    // jsdom has no touch support; the module only gates on this property.
    originalOntouchstart = window.ontouchstart;
    window.ontouchstart = null;
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true, writable: true });
    // Stub layout reads so any accidental getBoundingClientRect call in the
    // pull path is observable (and asserted against) in the tests below.
    document.querySelector(".navbar").getBoundingClientRect = () => ({ bottom: 64, top: 0, height: 64 });
  });

  afterEach(() => {
    window.ontouchstart = originalOntouchstart;
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("translates only the content wrapper and keeps the navbar untouched", () => {
    setupPullToRefresh({ trigger: vi.fn(), repaint: vi.fn() });
    const navbar = document.querySelector(".navbar");
    const content = contentTarget();
    navbar.style.transform = "translateY(0px)"; // sentinel: must not be overwritten

    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchmove", 200); // pulled = 100 -> damped 40px

    expect(content.style.transform).toBe("translateY(40px)");
    expect(navbar.style.transform).toBe("translateY(0px)");
  });

  it("shows the indicator without writing an inline top or reading layout", () => {
    // jsdom cannot reproduce iOS rubber-band overscroll (where the document
    // paints shifted while scrollY and getBoundingClientRect stay frozen), so
    // this test only pins the structure: the indicator's position is owned by
    // CSS (absolute inside <header>), and JS must not measure or pin it. The
    // old "72px" expectation encoded the very bug this fixes: a JS-measured
    // top frozen in layout space drifts above the navbar mid-pull.
    const navbar = document.querySelector(".navbar");
    const readSpy = vi.spyOn(navbar, "getBoundingClientRect");
    setupPullToRefresh({ trigger: vi.fn(), repaint: vi.fn() });
    const indicator = document.querySelector("[data-pull-indicator]");

    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchmove", 130); // pulled = 30 -> below threshold

    expect(indicator.dataset.active).toBe("true");
    expect(indicator.textContent).toBe("Pull to refresh");
    expect(indicator.style.top).toBe("");
    expect(readSpy).not.toHaveBeenCalled();
  });

  it("releases to refresh past the threshold and resets the content", () => {
    vi.useFakeTimers();
    const refresh = { trigger: vi.fn(), repaint: vi.fn() };
    setupPullToRefresh(refresh);
    const content = contentTarget();

    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchmove", 190); // pulled = 90 -> over 70 threshold
    dispatch(contentTarget(), "touchend");

    expect(refresh.trigger).toHaveBeenCalledTimes(1);
    expect(content.style.transform).toBe("translateY(0)");
  });

  it("does not refresh when released short of the threshold", () => {
    const refresh = { trigger: vi.fn(), repaint: vi.fn() };
    setupPullToRefresh(refresh);

    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchmove", 130); // pulled = 30
    dispatch(contentTarget(), "touchend");

    expect(refresh.trigger).not.toHaveBeenCalled();
    expect(refresh.repaint).toHaveBeenCalledTimes(1);
  });

  it("does not touch the list after an ordinary tap", () => {
    // With a transform, the list would carry off the fixed buttons before the click arrives.
    setupPullToRefresh({ trigger: vi.fn(), repaint: vi.fn() });
    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchend");
    expect(contentTarget().style.transform).toBe("");

    document.querySelector("[data-inbox-results]").dataset.selectionMode = "true";
    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchend");
    expect(contentTarget().style.transform).toBe("");
  });

  it("ignores gestures that start while a dialog or row menu is open", () => {
    document.body.insertAdjacentHTML("beforeend", "<dialog open></dialog>");
    const refresh = { trigger: vi.fn(), repaint: vi.fn() };
    setupPullToRefresh(refresh);
    const content = contentTarget();

    dispatch(contentTarget(), "touchstart", 100);
    dispatch(contentTarget(), "touchmove", 200);
    dispatch(contentTarget(), "touchend");

    // The gesture never engaged, so the wrapper is not touched.
    expect(content.style.transform).toBe("");
    expect(refresh.trigger).not.toHaveBeenCalled();
  });
});
