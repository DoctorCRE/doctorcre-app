import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createAgent } from "@ui-sdk/react/agent";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { act } from "react";
import type { DealsBoardControlsState } from "../src/ui/deals-board-controls.tsx";

type ControlsModule = typeof import("../src/ui/deals-board-controls.tsx");

const compiled = await build({
  entryPoints: ["src/ui/deals-board-controls.tsx"],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  jsx: "automatic",
});
const output = compiled.outputFiles[0];
assert.ok(output);
const moduleBag: { exports: unknown } = { exports: {} };
new Function("require", "module", "exports", output.text)(createRequire(import.meta.url), moduleBag, moduleBag.exports);
// The bundle comes directly from src/ui/deals-board-controls.tsx in this checkout.
const { mountDealsBoardControls } = moduleBag.exports as ControlsModule;

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='host'></div></body></html>", {
    url: "https://app.example.invalid/deals",
  });
  const win = dom.window;
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const assign = (key: string, value: unknown) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  assign("window", win);
  assign("document", win.document);
  assign("navigator", win.navigator);
  assign("HTMLElement", win.HTMLElement);
  assign("HTMLButtonElement", win.HTMLButtonElement);
  assign("HTMLFieldSetElement", win.HTMLFieldSetElement);
  assign("HTMLFormElement", win.HTMLFormElement);
  assign("HTMLInputElement", win.HTMLInputElement);
  assign("HTMLLabelElement", win.HTMLLabelElement);
  assign("HTMLSelectElement", win.HTMLSelectElement);
  assign("HTMLSlotElement", win.HTMLSlotElement);
  assign("HTMLTextAreaElement", win.HTMLTextAreaElement);
  assign("SVGElement", win.SVGElement);
  assign("Element", win.Element);
  assign("Node", win.Node);
  assign("DocumentFragment", win.DocumentFragment);
  assign("ShadowRoot", win.ShadowRoot);
  assign("AbortController", win.AbortController);
  assign("AbortSignal", win.AbortSignal);
  assign("Event", win.Event);
  assign("KeyboardEvent", win.KeyboardEvent);
  assign("MouseEvent", win.MouseEvent);
  assign("PointerEvent", win.MouseEvent);
  assign("FocusEvent", win.FocusEvent);
  assign("CustomEvent", win.CustomEvent);
  assign("MutationObserver", win.MutationObserver);
  assign("getComputedStyle", win.getComputedStyle.bind(win));
  assign("requestAnimationFrame", (cb: FrameRequestCallback) => {
    cb(0);
    return 0;
  });
  assign("cancelAnimationFrame", () => {});
  assign(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Stub top-layer popover and layout APIs absent from jsdom.
  Object.defineProperty(win.HTMLElement.prototype, "showPopover", {
    configurable: true,
    value(this: HTMLElement) {
      this.setAttribute("data-popover-open", "");
    },
  });
  Object.defineProperty(win.HTMLElement.prototype, "hidePopover", {
    configurable: true,
    value(this: HTMLElement) {
      this.removeAttribute("data-popover-open");
    },
  });
  Object.defineProperty(win.Element.prototype, "getAnimations", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(win.Element.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
  Object.defineProperty(win.Element.prototype, "checkVisibility", {
    configurable: true,
    value(this: Element) {
      return !this.closest("[hidden]");
    },
  });
  Object.defineProperty(win.Element.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  win.document.elementFromPoint = () => null;
  win.document.elementsFromPoint = () => [];
  const style = win.document.createElement("style");
  style.textContent = "[popover] { display: block !important }";
  win.document.head.append(style);
  assign("__UI_SDK_STRICT__", true);

  return {
    dom,
    host: win.document.getElementById("host"),
    cleanup() {
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

async function flush(work: () => void | Promise<void> = () => {}): Promise<void> {
  const previous = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  try {
    await act(async () => {
      await work();
    });
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    else Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previous);
  }
}

const baseState = (): DealsBoardControlsState => ({
  owners: [
    { value: "all", label: "All" },
    { value: "joe", label: "Joe" },
    { value: "dell", label: "Dell" },
  ],
  owner: "all",
  view: "board",
  timelineEnabled: true,
  parkedVisible: true,
  parkedOpen: false,
  listOptionsVisible: false,
  groupBy: "phase",
  columns: [],
});

test("Deals board controls render ui-sdk primitives and dispatch owner, view, and parked changes", async (t) => {
  const { dom, host, cleanup } = installDom();
  assert.ok(host);

  const events: string[] = [];
  let state = baseState();
  let handle: ReturnType<typeof mountDealsBoardControls> | undefined;
  await flush(() => {
    handle = mountDealsBoardControls(host, state, {
      onOwnerChange(owner) {
        events.push(`owner:${owner}`);
        state = { ...state, owner };
        handle?.update(state);
      },
      onViewChange(view) {
        events.push(`view:${view}`);
        state = { ...state, view, listOptionsVisible: view === "list" };
        handle?.update(state);
      },
      onParkedToggle(open) {
        events.push(`parked:${open}`);
        state = { ...state, parkedOpen: open };
        handle?.update(state);
      },
      onGroupByChange(groupBy) {
        events.push(`group:${groupBy}`);
        state = { ...state, groupBy };
        handle?.update(state);
      },
      onColumnChange(column, checked) {
        events.push(`col:${column}:${checked}`);
        const next = checked
          ? [...new Set([...state.columns, column])]
          : state.columns.filter((entry) => entry !== column);
        state = { ...state, columns: next };
        handle?.update(state);
      },
    });
  });
  assert.ok(handle);
  const mounted = handle;
  t.after(async () => {
    await flush(() => {
      mounted.unmount();
    });
    cleanup();
  });

  const ownerGroup = host.querySelector('#boardChips[data-slot="toggle-group"]');
  assert.ok(ownerGroup, "renders owner ToggleGroup");
  const ownerButtons = [...ownerGroup.querySelectorAll<HTMLButtonElement>('button[data-slot="toggle"]')];
  assert.deepEqual(
    ownerButtons.map((button) => button.textContent),
    ["All", "Joe", "Dell"],
  );
  assert.equal(ownerButtons[0]?.getAttribute("aria-pressed"), "true");

  await flush(() => {
    ownerButtons[1]?.click();
  });
  assert.deepEqual(events, ["owner:joe"]);
  assert.equal(ownerButtons[1]?.getAttribute("aria-pressed"), "true");

  const parked = host.querySelector<HTMLButtonElement>('#parkedToggle[data-slot="toggle"]');
  assert.ok(parked);
  await flush(() => {
    parked.click();
  });
  assert.equal(parked.getAttribute("aria-pressed"), "true");

  const listButton = host.querySelector<HTMLButtonElement>('#listView[data-slot="toggle"]');
  assert.ok(listButton);
  await flush(() => {
    listButton.click();
  });
  assert.equal(listButton.getAttribute("aria-pressed"), "true");

  const optionsTrigger = host.querySelector<HTMLButtonElement>('#dealListOptionsOpen[data-slot="popover-trigger"]');
  assert.ok(optionsTrigger && !optionsTrigger.hidden, "List options trigger appears on List view");
  await flush(() => {
    optionsTrigger.click();
  });

  const popover = dom.window.document.querySelector('#dealListOptions[data-slot="popover-content"]');
  assert.ok(popover && !popover.hasAttribute("hidden"), "List options PopoverContent opens");

  const groupSelect = popover.querySelector<HTMLSelectElement>("#dealListGroup");
  assert.ok(groupSelect);
  await flush(() => {
    groupSelect.value = "market";
    groupSelect.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  });

  const marketCheckbox = [...popover.querySelectorAll<HTMLElement>('[data-slot="checkbox"]')].find((node) =>
    node.closest('[data-slot="field"]')?.textContent?.includes("Market"),
  );
  assert.ok(marketCheckbox);
  await flush(() => {
    marketCheckbox.click();
  });
  assert.equal(marketCheckbox.getAttribute("aria-checked"), "true");
  assert.ok(events.includes("group:market"));
  assert.ok(events.includes("col:market:true"));

  state = { ...state, view: "board", listOptionsVisible: false };
  await flush(() => {
    mounted.update(state);
  });
  assert.equal(
    Boolean(dom.window.document.querySelector('#dealListOptions[data-slot="popover-content"]')),
    false,
    "hiding list options programmatically closes the open popover via its controller",
  );
});

test("Deals board controls expose named agent-ready controls through ui-sdk agent bridge", async (t) => {
  const { host, cleanup } = installDom();
  assert.ok(host);

  const agent = createAgent();
  let state: DealsBoardControlsState = { ...baseState(), view: "list", listOptionsVisible: true };
  let handle: ReturnType<typeof mountDealsBoardControls> | undefined;
  await flush(() => {
    handle = mountDealsBoardControls(host, state, {
      onOwnerChange(owner) {
        state = { ...state, owner };
        handle?.update(state);
      },
      onViewChange(view) {
        state = { ...state, view, listOptionsVisible: view === "list" };
        handle?.update(state);
      },
      onParkedToggle(open) {
        state = { ...state, parkedOpen: open };
        handle?.update(state);
      },
      onGroupByChange(groupBy) {
        state = { ...state, groupBy };
        handle?.update(state);
      },
      onColumnChange(column, checked) {
        const next = checked
          ? [...new Set([...state.columns, column])]
          : state.columns.filter((entry) => entry !== column);
        state = { ...state, columns: next };
        handle?.update(state);
      },
    });
  });
  assert.ok(handle);
  const mounted = handle;
  t.after(async () => {
    await flush(() => {
      mounted.unmount();
    });
    cleanup();
  });

  const components = agent.snapshot().filter((entry) => !entry.offPage && entry.component !== "more");
  assert.ok(components.length > 0, "ui-sdk agent sees mounted controls");
  for (const entry of components) {
    assert.ok(entry.label, `${entry.component} ${entry.ref} has an accessible label`);
  }
  const labels = components.map((entry) => entry.label);
  for (const expected of ["Deal owner", "View mode", "Parked", "List options"]) {
    assert.ok(labels.includes(expected), `${expected} is visible in agent snapshot (${labels.join(", ")})`);
  }

  const ownerEntry = components.find((entry) => entry.label === "Deal owner");
  assert.ok(ownerEntry, "Deal owner entry exists in snapshot");
  const dellItem = ownerEntry.items?.find((item) => item.label === "Dell" || item.value === "dell");
  const dellTarget = dellItem?.value ?? "dell";

  const result = await agent.act({
    steps: [
      { ref: "Deal owner", action: "setValue", args: [[dellTarget]] },
      { ref: "Parked", action: "toggle" },
    ],
  });
  await flush();
  assert.equal(result.ok, true, result.error?.message ?? "agent act succeeded");
  assert.equal(state.owner, "dell");
  assert.equal(state.parkedOpen, true);
});

test("View ToggleGroup omits timeline and moves ArrowRight focus from List to Closed deals when timeline is disabled", async (t) => {
  const { dom, host, cleanup } = installDom();
  assert.ok(host);

  let state: DealsBoardControlsState = { ...baseState(), timelineEnabled: false };
  let handle: ReturnType<typeof mountDealsBoardControls> | undefined;
  await flush(() => {
    handle = mountDealsBoardControls(host, state, {
      onOwnerChange() {},
      onViewChange(view) {
        state = { ...state, view };
        handle?.update(state);
      },
      onParkedToggle() {},
      onGroupByChange() {},
      onColumnChange() {},
    });
  });
  assert.ok(handle);
  const mounted = handle;
  t.after(async () => {
    await flush(() => {
      mounted.unmount();
    });
    cleanup();
  });

  assert.equal(
    Boolean(host.querySelector("#timelineView")),
    false,
    "omits timeline toggle when timelineEnabled is false",
  );

  const listButton = host.querySelector<HTMLButtonElement>('#listView[data-slot="toggle"]');
  const closedButton = host.querySelector<HTMLButtonElement>('#closedView[data-slot="toggle"]');
  assert.ok(listButton && closedButton);

  await flush(() => {
    listButton.focus();
    listButton.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.equal(dom.window.document.activeElement?.id, "closedView", "ArrowRight moves from List to Closed deals");
  assert.equal(closedButton.getAttribute("tabindex"), "0", "visible Closed deals toggle owns the roving tab stop");

  state = { ...state, timelineEnabled: true };
  await flush(() => {
    mounted.update(state);
  });
  assert.equal(
    Boolean(host.querySelector<HTMLButtonElement>('#timelineView[data-slot="toggle"]')),
    true,
    "mounts timeline toggle once timelineEnabled becomes true",
  );
  await flush(() => {
    listButton.focus();
    listButton.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  assert.equal(dom.window.document.activeElement?.id, "timelineView", "ArrowRight reaches Timeline when enabled");
});
