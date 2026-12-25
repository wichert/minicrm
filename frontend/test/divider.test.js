import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupDivider } from "../src/divider.js";

const width = () => document.documentElement.style.getPropertyValue("--ws-list-width");
const divider = () => document.querySelector("[data-divider]");
const pointer = (type, clientX) => divider().dispatchEvent(new MouseEvent(type, { clientX, button: 0, bubbles: true }));
const press = (key) => divider().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));

function start({ saved, innerWidth = 1440 } = {}) {
  window.localStorage.clear();
  if (saved) {
    window.localStorage.setItem("minicrm-list-width", saved);
  }
  window.innerWidth = innerWidth;
  document.body.innerHTML = '<div data-workspace><div data-divider role="separator"></div></div>';
  setupDivider();
}

describe("the divider", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("follows the pointer within its limits and remembers the width", () => {
    start();
    expect(width()).toBe("400px");
    pointer("pointermove", 500); // Not pressed yet.
    expect(width()).toBe("400px");
    pointer("pointerdown", 403);
    pointer("pointermove", 453);
    expect(width()).toBe("450px");
    expect(window.localStorage.length).toBe(0);
    pointer("pointermove", 900);
    expect(width()).toBe("560px");
    pointer("pointermove", 100);
    expect(width()).toBe("320px");
    pointer("pointermove", 483);
    pointer("pointerup", 483);
    pointer("pointermove", 350);
    expect(width()).toBe("480px");
    expect(window.localStorage.getItem("minicrm-list-width")).toBe("480");
    expect(document.querySelector("[data-resizing]")).toBeNull();
  });

  it("works with the keyboard and tells its value", () => {
    start({ saved: "480" });
    press("ArrowRight");
    expect([width(), divider().getAttribute("aria-valuenow")]).toEqual(["496px", "496"]);
    press("ArrowLeft");
    press("ArrowLeft");
    expect(width()).toBe("464px");
    press("End");
    expect(width()).toBe("560px");
    press("Home");
    expect(width()).toBe("320px");
  });

  it("goes back to normal with a double-click", () => {
    start({ saved: "480" });
    divider().dispatchEvent(new MouseEvent("dblclick"));
    expect(width()).toBe("400px");
    expect(window.localStorage.length).toBe(0);
  });

  it("leaves room for the thread, and takes its own width back in a larger window", () => {
    start({ saved: "560", innerWidth: 1280 });
    expect([width(), divider().getAttribute("aria-valuemax")]).toEqual(["480px", "480"]);
    pointer("pointerdown", 480); // A click without dragging.
    pointer("pointerup", 480);
    expect(window.localStorage.getItem("minicrm-list-width")).toBe("560");
    window.innerWidth = 1600;
    window.dispatchEvent(new Event("resize"));
    expect(width()).toBe("560px");
  });

  it.each(["nonsense", "-5", "99999"])("copes with %s in the storage", (saved) => {
    start({ saved });
    expect(["320px", "400px", "560px"]).toContain(width());
  });

  it("works without storage", () => {
    start();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    press("ArrowRight");
    expect(width()).toBe("416px");
  });
});
