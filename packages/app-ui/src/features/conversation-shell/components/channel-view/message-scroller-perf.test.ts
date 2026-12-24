// @vitest-environment happy-dom
import React, { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let mockPageSettled = true;
vi.mock("@/navigation/page-stack", () => ({
  usePageSettled: () => mockPageSettled,
}));

import { MessageScroller, type MessageScrollerHandle } from "./message-scroller";

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  constructor(cb: ResizeObserverCallback) {
    this.callback = cb;
    MockResizeObserver.instances.push(this);
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  unobserve() {}
  disconnect() {}
  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe("MessageScroller performance & anchor invariants (#151)", () => {
  let frames: Map<number, FrameRequestCallback>;
  let seq: number;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mockPageSettled = true;
    MockResizeObserver.instances = [];
    frames = new Map();
    seq = 0;
    vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
      frames.set(++seq, fn);
      return seq;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function flushFrames() {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((fn) => fn(16));
  }

  function makeProps(
    overrides: Partial<React.ComponentProps<typeof MessageScroller<string>>> = {},
  ): React.ComponentProps<typeof MessageScroller<string>> {
    return {
      items: [],
      itemKey: (i: string) => i,
      renderItem: (i: string) => React.createElement("div", {}, i),
      initialAnchor: { kind: "bottom" },
      follow: true,
      atBottomThreshold: 20,
      reachEdgeDistance: 32,
      onReachTop: () => {},
      onReachBottom: () => {},
      onAtBottomChange: () => {},
      onTopItemChange: () => {},
      controlRef: createRef<MessageScrollerHandle>(),
      firstPaintRows: 12,
      ...overrides,
    };
  }

  it("keeps firstPaint armed across 0 → 5 → 49 incremental load and batches 49 into 12 then 49", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      await act(async () => root.render(React.createElement(MessageScroller<string>, makeProps({ items: [] }))));
      await act(async () => flushFrames());
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(0);

      const five = Array.from({ length: 5 }, (_, i) => `m${i}`);
      await act(async () => root.render(React.createElement(MessageScroller<string>, makeProps({ items: five }))));
      await act(async () => flushFrames());
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(5);

      const fortyNine = Array.from({ length: 49 }, (_, i) => `m${i}`);
      await act(async () =>
        root.render(React.createElement(MessageScroller<string>, makeProps({ items: fortyNine }))),
      );
      // Bulk arrival after empty/5-row start still mounts only the bottom 12 rows first.
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(12);
      expect(host.querySelector('[data-scroller-key="m48"]')).not.toBeNull();
      expect(host.querySelector('[data-scroller-key="m0"]')).toBeNull();

      await act(async () => flushFrames());
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(49);
      expect(host.querySelector('[data-scroller-key="m0"]')).not.toBeNull();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("defers second batch until pageSettled flips true, and does not blink short conversations on live append", async () => {
    mockPageSettled = false;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const items = Array.from({ length: 30 }, (_, i) => `m${i}`);
    try {
      await act(async () => root.render(React.createElement(MessageScroller<string>, makeProps({ items }))));
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(12);
      // Even if frames tick while PageStack transition is still moving, batch 2 waits.
      await act(async () => flushFrames());
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(12);

      // Transition settles -> next frame expands all 30 rows.
      mockPageSettled = true;
      await act(async () => root.render(React.createElement(MessageScroller<string>, makeProps({ items }))));
      await act(async () => flushFrames());
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(30);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }

    // Short conversation (12 items) + 1 live append (13 items) must keep row 0 mounted continuously.
    const host2 = document.createElement("div");
    document.body.append(host2);
    const root2 = createRoot(host2);
    try {
      const twelve = Array.from({ length: 12 }, (_, i) => `s${i}`);
      await act(async () =>
        root2.render(React.createElement(MessageScroller<string>, makeProps({ items: twelve }))),
      );
      expect(host2.querySelectorAll("[data-scroller-key]").length).toBe(12);

      const thirteen = [...twelve, "s12"];
      await act(async () =>
        root2.render(React.createElement(MessageScroller<string>, makeProps({ items: thirteen }))),
      );
      expect(host2.querySelectorAll("[data-scroller-key]").length).toBe(13);
      expect(host2.querySelector('[data-scroller-key="s0"]')).not.toBeNull();
    } finally {
      await act(async () => root2.unmount());
      host2.remove();
    }
  });

  it("skips row rect scan while pinned at bottom, captures anchor on first scroll-up, and holds offset on prepend & image growth", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onAtBottomChange = vi.fn();
    const onTopItemChange = vi.fn();

    // Synthetic vertical geometry driven by a mutable row height map.
    const rowHeights = new Map<string, number>();
    const items = Array.from({ length: 20 }, (_, i) => `r${i}`);
    for (const k of items) rowHeights.set(k, 100);

    let scrollerEl: HTMLDivElement | null = null;
    const viewportHeight = 400;
    let currentScrollTop = 0;

    function computeRowTop(scroller: HTMLDivElement, key: string): number {
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-scroller-key]")];
      let y = 0;
      for (const r of rows) {
        const k = r.dataset.scrollerKey!;
        if (k === key) return y - currentScrollTop;
        y += rowHeights.get(k) ?? 100;
      }
      return -currentScrollTop;
    }

    function computeScrollHeight(scroller: HTMLDivElement): number {
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-scroller-key]")];
      return rows.reduce((sum, r) => sum + (rowHeights.get(r.dataset.scrollerKey!) ?? 100), 0);
    }

    const rowRectSpy = vi.fn();

    function instrumentDom(scroller: HTMLDivElement) {
      if (scrollerEl !== scroller) {
        scrollerEl = scroller;
        Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewportHeight });
        Object.defineProperty(scroller, "scrollHeight", {
          configurable: true,
          get: () => computeScrollHeight(scroller),
        });
        Object.defineProperty(scroller, "scrollTop", {
          configurable: true,
          get: () => currentScrollTop,
          set: (v: number) => {
            const max = Math.max(0, computeScrollHeight(scroller) - viewportHeight);
            currentScrollTop = Math.max(0, Math.min(max, v));
          },
        });
        scroller.getBoundingClientRect = () =>
          ({ top: 0, bottom: viewportHeight, height: viewportHeight, left: 0, right: 360, width: 360, x: 0, y: 0, toJSON() {} }) as DOMRect;
      }
      for (const r of scroller.querySelectorAll<HTMLElement>("[data-scroller-key]")) {
        const k = r.dataset.scrollerKey!;
        r.getBoundingClientRect = () => {
          rowRectSpy(k);
          const top = computeRowTop(scroller, k);
          const h = rowHeights.get(k) ?? 100;
          return { top, bottom: top + h, height: h, left: 0, right: 360, width: 360, x: 0, y: top, toJSON() {} } as DOMRect;
        };
      }
    }

    try {
      await act(async () =>
        root.render(
          React.createElement(
            MessageScroller<string>,
            makeProps({ items, firstPaintRows: 24, onAtBottomChange, onTopItemChange }),
          ),
        ),
      );
      const scroller = host.querySelector<HTMLDivElement>("[data-message-scroller]")!;
      instrumentDom(scroller);

      // Pin to bottom via ResizeObserver settle: must NOT call row getBoundingClientRect.
      rowRectSpy.mockClear();
      await act(async () => {
        currentScrollTop = 1600;
        MockResizeObserver.instances.forEach((ro) => ro.trigger());
      });
      expect(rowRectSpy).not.toHaveBeenCalled();

      // First scroll up away from bottom (to r10 at offset 0 -> scrollTop = 1000).
      await act(async () => {
        currentScrollTop = 1000;
        scroller.dispatchEvent(new Event("scroll"));
      });
      expect(onAtBottomChange).toHaveBeenLastCalledWith(false);
      expect(onTopItemChange).toHaveBeenLastCalledWith("r10");

      // Image above r10 (r5) grows by +150px -> ResizeObserver settle compensates scrollTop by +150px.
      rowHeights.set("r5", 250);
      await act(async () => {
        MockResizeObserver.instances.forEach((ro) => ro.trigger());
      });
      expect(currentScrollTop).toBe(1150);
      expect(computeRowTop(scroller, "r10")).toBe(0);

      // Prepend 5 older history items above -> layout effect settle compensates scrollTop by +500px.
      const prepended = [...Array.from({ length: 5 }, (_, i) => `old${i}`), ...items];
      for (let i = 0; i < 5; i += 1) rowHeights.set(`old${i}`, 100);
      await act(async () => {
        root.render(
          React.createElement(
            MessageScroller<string>,
            makeProps({ items: prepended, firstPaintRows: 24, onAtBottomChange, onTopItemChange }),
          ),
        );
        instrumentDom(scroller);
        MockResizeObserver.instances.forEach((ro) => ro.trigger());
      });
      expect(computeRowTop(scroller, "r10")).toBe(0);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it("releases partial slice, notifies onAtBottomChange(false), and preserves anchor when user scrolls up mid-transition", async () => {
    mockPageSettled = false;
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onTopItemChange = vi.fn();
    const onAtBottomChange = vi.fn();
    const items = Array.from({ length: 30 }, (_, i) => `m${i}`);

    let currentScrollTop = 800; // 12 rows * 100px - 400px viewport = 800
    const viewportHeight = 400;

    function wireGeometry(scroller: HTMLDivElement) {
      const computeHeight = () => scroller.querySelectorAll("[data-scroller-key]").length * 100;
      Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewportHeight });
      Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: computeHeight });
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get: () => currentScrollTop,
        set: (v: number) => {
          currentScrollTop = Math.max(0, Math.min(Math.max(0, computeHeight() - viewportHeight), v));
        },
      });
      scroller.getBoundingClientRect = () =>
        ({ top: 0, bottom: viewportHeight, height: viewportHeight, left: 0, right: 360, width: 360, x: 0, y: 0, toJSON() {} }) as DOMRect;
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-scroller-key]")];
      rows.forEach((r, idx) => {
        r.getBoundingClientRect = () => {
          const top = idx * 100 - currentScrollTop;
          return { top, bottom: top + 100, height: 100, left: 0, right: 360, width: 360, x: 0, y: top, toJSON() {} } as DOMRect;
        };
      });
    }

    try {
      await act(async () =>
        root.render(
          React.createElement(
            MessageScroller<string>,
            makeProps({ items, onTopItemChange, onAtBottomChange }),
          ),
        ),
      );
      const scroller = host.querySelector<HTMLDivElement>("[data-message-scroller]")!;
      wireGeometry(scroller);
      // Initial partial slice = m18..m29 (12 rows). Sync once at bottom.
      await act(async () => {
        MockResizeObserver.instances.forEach((ro) => ro.trigger());
      });
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(12);

      // User scrolls up mid-transition (pageSettled still false!) to m20 (idx 2 -> scrollTop = 200).
      await act(async () => {
        currentScrollTop = 200;
        scroller.dispatchEvent(new Event("scroll"));
      });
      // Anchor captured on m20, AND partial slice released to all 30 rows even before pageSettled!
      expect(onTopItemChange).toHaveBeenCalledWith("m20");
      expect(host.querySelectorAll("[data-scroller-key]").length).toBe(30);
      // Re-wire geometry for the 30 rows and run ResizeObserver settle -> m20 stays at top (idx 20 -> scrollTop = 2000)
      // and parent receives onAtBottomChange(false) so the scroll-to-bottom button can appear.
      wireGeometry(scroller);
      await act(async () => {
        MockResizeObserver.instances.forEach((ro) => ro.trigger());
      });
      expect(currentScrollTop).toBe(2000);
      expect(onAtBottomChange).toHaveBeenCalledWith(false);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
