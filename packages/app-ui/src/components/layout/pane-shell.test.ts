// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FloatingPaneChrome } from "./pane-shell";

class MockResizeObserver {
  static last: MockResizeObserver | null = null;
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  disconnected = false;
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb;
    MockResizeObserver.last = this;
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {
    this.disconnected = true;
  }
  emit(height: number) {
    this.callback(
      [
        {
          target: this.observed[0]!,
          borderBoxSize: [{ blockSize: height, inlineSize: 360 }] as unknown as ReadonlyArray<ResizeObserverSize>,
          contentRect: { height } as DOMRectReadOnly,
        } as unknown as ResizeObserverEntry,
      ],
      this as unknown as ResizeObserver,
    );
  }
}

describe("FloatingPaneChrome (#151)", () => {
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    MockResizeObserver.last = null;
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("avoids synchronous offsetHeight on mount and publishes --pane-chrome-height via ResizeObserver", async () => {
    const pane = document.createElement("main");
    document.body.append(pane);
    const root = createRoot(pane);
    const offsetHeightSpy = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
    const setPropertySpy = vi.spyOn(pane.style, "setProperty");

    try {
      await act(async () =>
        root.render(
          React.createElement(FloatingPaneChrome, {
            clearance: "scroller",
            children: React.createElement("header", {}, "title"),
          }),
        ),
      );

      // Must NOT synchronously force layout via offsetHeight during mount.
      expect(offsetHeightSpy).not.toHaveBeenCalled();
      expect(MockResizeObserver.last).not.toBeNull();

      await act(async () => {
        MockResizeObserver.last!.emit(56.4);
      });
      expect(pane.style.getPropertyValue("--pane-chrome-height")).toBe("56px");
      expect(setPropertySpy).toHaveBeenCalledTimes(1);

      // Unchanged rounded height does not re-dirty style.
      await act(async () => {
        MockResizeObserver.last!.emit(56.2);
      });
      expect(setPropertySpy).toHaveBeenCalledTimes(1);

      // Height change updates CSS var.
      await act(async () => {
        MockResizeObserver.last!.emit(100);
      });
      expect(pane.style.getPropertyValue("--pane-chrome-height")).toBe("100px");
      expect(setPropertySpy).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => root.unmount());
      expect(MockResizeObserver.last!.disconnected).toBe(true);
      expect(pane.style.getPropertyValue("--pane-chrome-height")).toBe("");
      pane.remove();
    }
  });
});
