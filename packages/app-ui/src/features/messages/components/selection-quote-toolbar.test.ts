// @vitest-environment happy-dom
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SelectionQuoteToolbar } from "./selection-quote-toolbar";

function installCoarseMedia(initialCoarse: boolean) {
  let coarse = initialCoarse;
  const listeners = new Set<() => void>();

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      get matches() {
        return query === "(pointer: coarse)" ? coarse : false;
      },
      addEventListener: (_type: string, cb: () => void) => {
        if (query === "(pointer: coarse)") listeners.add(cb);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        if (query === "(pointer: coarse)") listeners.delete(cb);
      },
    }),
  });

  return {
    setCoarse(next: boolean) {
      coarse = next;
      for (const cb of listeners) cb();
    },
  };
}

function mockNonCollapsedSelection(textNode: Text) {
  const rect = { top: 120, bottom: 140, left: 40, right: 160, width: 120, height: 20 };
  const range = { getBoundingClientRect: () => rect };
  vi.spyOn(window, "getSelection").mockReturnValue({
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: textNode,
    focusNode: textNode,
    toString: () => textNode.data,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(),
  } as unknown as Selection);
}

describe("SelectionQuoteToolbar — disabled on touch, preserved on mouse (#task:147)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let boundary: HTMLDivElement;
  let body: HTMLDivElement;
  let textNode: Text;
  let media: ReturnType<typeof installCoarseMedia>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    media = installCoarseMedia(false);

    boundary = document.createElement("div");
    body = document.createElement("div");
    body.setAttribute("data-message-body", "");
    textNode = document.createTextNode("Selectable snippet inside message");
    body.appendChild(textNode);
    boundary.appendChild(body);
    document.body.appendChild(boundary);

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    boundary.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("stays completely inert on coarse-pointer (touch) devices", async () => {
    media.setCoarse(true);
    mockNonCollapsedSelection(textNode);

    const boundaryRef = createRef<HTMLElement>();
    (boundaryRef as { current: HTMLElement | null }).current = boundary;

    await act(async () => {
      root.render(
        React.createElement(SelectionQuoteToolbar, {
          boundaryRef,
          draftKey: "conv-1",
        }),
      );
    });

    await act(async () => {
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keyup", { shiftKey: true, bubbles: true }));
      vi.runAllTimers();
    });

    expect(document.querySelector('[role="toolbar"]')).toBeNull();
  });

  it("shows on fine-pointer mouse selection and ignores synthetic mouseup after touch pointers", async () => {
    media.setCoarse(false);
    mockNonCollapsedSelection(textNode);

    const boundaryRef = createRef<HTMLElement>();
    (boundaryRef as { current: HTMLElement | null }).current = boundary;

    await act(async () => {
      root.render(
        React.createElement(SelectionQuoteToolbar, {
          boundaryRef,
          draftKey: "conv-1",
        }),
      );
    });

    // Hybrid touch event followed by synthetic mouseup must not open the desktop toolbar.
    await act(async () => {
      document.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }),
      );
      document.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }),
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      vi.runAllTimers();
    });
    expect(document.querySelector('[role="toolbar"]')).toBeNull();

    // Mouse selection opens the toolbar normally.
    await act(async () => {
      document.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
      );
      document.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
      );
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      vi.runAllTimers();
    });
    const toolbar = document.querySelector('[role="toolbar"]');
    expect(toolbar).toBeTruthy();
    expect(toolbar?.querySelectorAll("button").length).toBe(2);
  });
});
