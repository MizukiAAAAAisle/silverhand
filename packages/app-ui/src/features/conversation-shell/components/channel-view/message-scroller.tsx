import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  startTransition,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from "react";
import { cn } from "@/lib/cn";
import { usePageSettled } from "@/navigation/page-stack";

const ANCHOR_ROWS = 4;
// Rows mounted in the first frame, around the initial anchor: enough to fill
// a tall viewport. The rest of the window mounts in the following frames.
const FIRST_PAINT_ROWS = 24;
const LIVE_APPEND_BYPASS_MAX = 3;

export interface MessageScrollerHandle {
  scrollToBottom(): void;
  /** False when the row is not in the loaded window. */
  scrollToKey(key: string, align: "start" | "center"): boolean;
}

export type MessageScrollerAnchor =
  | { kind: "bottom" }
  | { kind: "key"; key: string; align: "start" | "center" };

/**
 * The message list's scroll engine. Every loaded row is real DOM, so heights
 * come from layout and are never estimated. The reader's place is held as
 * (first visible row, its offset); any change above it — older pages
 * prepended, an image loading, an edit — is compensated before paint, so rows
 * never visibly move. A reader at the bottom stays at the bottom instead.
 *
 * `MessageList` depends only on this props/handle contract, so the engine can
 * be swapped (back to a virtualizer, say) without touching its callers.
 */
export function MessageScroller<T>({
  items,
  itemKey,
  renderItem,
  header,
  footer,
  initialAnchor,
  follow,
  atBottomThreshold,
  reachEdgeDistance,
  onReachTop,
  onReachBottom,
  onAtBottomChange,
  onTopItemChange,
  controlRef,
  firstPaintRows = FIRST_PAINT_ROWS,
  restAt = "bottom",
  className,
}: {
  items: readonly T[];
  itemKey: (item: T) => string;
  renderItem: (item: T) => ReactNode;
  header?: ReactNode;
  footer?: ReactNode;
  /** Read once, when the engine mounts. */
  initialAnchor: MessageScrollerAnchor;
  /** Whether a reader at the bottom is kept there as content grows. */
  follow: boolean;
  atBottomThreshold: number;
  /** How close to either end the next page is requested. */
  reachEdgeDistance: number;
  onReachTop: () => void;
  onReachBottom: () => void;
  onAtBottomChange: (atBottom: boolean) => void;
  onTopItemChange: (key: string) => void;
  controlRef: Ref<MessageScrollerHandle>;
  /** Initial row slice mounted on first paint before expanding the rest. */
  firstPaintRows?: number;
  /** Where content shorter than the viewport rests: against the composer, or
   *  under the header (a thread reads down from its root). */
  restAt?: "bottom" | "top";
  className?: string;
}): JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  // The first visible rows with their offsets. Several, because the top one
  // can change key when older rows merge into it (an activity cluster).
  const anchorRef = useRef<{ key: string; offset: number }[]>([]);
  const atBottomRef = useRef<boolean | null>(null);
  const lastScrollTopRef = useRef(0);
  // Content height at the last settle. When it differs, the DOM changed size
  // since the anchor was taken, and the anchor must be applied, not re-read.
  const settledHeightRef = useRef(0);
  // A disclosure the reader just toggled. Its growth must extend downward from
  // where they are reading, even at the bottom, instead of being pinned under
  // the composer; collapsing must not leave it out of view.
  const toggledRef = useRef<HTMLElement | null>(null);
  const latest = useRef({ follow, atBottomThreshold, reachEdgeDistance });
  latest.current = { follow, atBottomThreshold, reachEdgeDistance };
  const callbacks = useRef({ onReachTop, onReachBottom, onAtBottomChange, onTopItemChange });
  callbacks.current = { onReachTop, onReachBottom, onAtBottomChange, onTopItemChange };
  const initialAnchorRef = useRef(initialAnchor);

  // Mounting a whole window (100+ rows of markdown) costs several hundred ms,
  // so a fresh mount paints only the rows around its anchor and adds the rest
  // once the page transition settles. Keep `firstPaint` armed until the stream
  // actually has more than `firstPaintRows` items so an uncached 0 → 5 → 49
  // arrival still batches instead of mounting all 49 rows synchronously.
  const pageSettled = usePageSettled();
  const [firstPaint, setFirstPaint] = useState(true);
  const firstPaintRef = useRef(firstPaint);
  firstPaintRef.current = firstPaint;
  const [previousItemCount, setPreviousItemCount] = useState(items.length);
  if (previousItemCount !== items.length) {
    setPreviousItemCount(items.length);
    if (
      firstPaint &&
      previousItemCount > 0 &&
      previousItemCount <= firstPaintRows &&
      items.length > firstPaintRows &&
      items.length - previousItemCount <= LIVE_APPEND_BYPASS_MAX
    ) {
      // Small live append pushing a short conversation past `firstPaintRows`:
      // disarm immediately so the oldest row does not blink out for one frame.
      setFirstPaint(false);
    }
  }

  const rendered = useMemo(() => {
    if (!firstPaint || items.length <= firstPaintRows) {
      return items;
    }
    const anchor = initialAnchorRef.current;
    const index =
      anchor.kind === "key" ? items.findIndex((item) => itemKey(item) === anchor.key) : -1;
    const end =
      index < 0 ? items.length : Math.min(items.length, index + Math.ceil(firstPaintRows / 2));
    return items.slice(Math.max(0, end - firstPaintRows), end);
  }, [items, itemKey, firstPaint, firstPaintRows]);
  const partial = rendered.length < items.length;
  const partialRef = useRef(partial);
  partialRef.current = partial;
  const pinnedBottomDuringPartialRef = useRef(
    initialAnchor.kind === "bottom" && follow,
  );
  useEffect(() => {
    if (!firstPaint || !partial || !pageSettled) {
      return;
    }
    const frame = requestAnimationFrame(() => startTransition(() => setFirstPaint(false)));
    return () => cancelAnimationFrame(frame);
  }, [firstPaint, partial, pageSettled]);

  const findRow = useCallback((key: string): HTMLElement | null => {
    const rows = rowsRef.current;
    if (!rows) {
      return null;
    }
    return rows.querySelector<HTMLElement>(`:scope > [data-scroller-key="${CSS.escape(key)}"]`);
  }, []);

  // A hidden scroller (display: none) reports zero geometry; reading it would
  // lose the reader's place, so every pass skips it.
  const visibleScroller = useCallback((): HTMLDivElement | null => {
    const scroller = scrollerRef.current;
    return scroller && scroller.clientHeight > 0 ? scroller : null;
  }, []);

  const captureAnchor = useCallback(() => {
    const scroller = visibleScroller();
    const rows = rowsRef.current;
    if (!scroller || !rows) {
      return;
    }
    const top = scroller.getBoundingClientRect().top;
    const children = rows.children;
    let low = 0;
    let high = children.length - 1;
    let found: HTMLElement | null = null;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const row = children[mid] as HTMLElement;
      if (row.getBoundingClientRect().bottom > top) {
        found = row;
        high = mid - 1;
      } else {
        low = mid + 1;
      }
    }
    const anchors: { key: string; offset: number }[] = [];
    for (let row = found; row && anchors.length < ANCHOR_ROWS;) {
      anchors.push({
        key: row.dataset.scrollerKey!,
        offset: row.getBoundingClientRect().top - top,
      });
      row = row.nextElementSibling as HTMLElement | null;
    }
    anchorRef.current = anchors;
  }, [visibleScroller]);

  const sync = useCallback(() => {
    const scroller = visibleScroller();
    if (!scroller) {
      return;
    }

    const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    const scrolledUp = scroller.scrollTop < lastScrollTopRef.current;
    lastScrollTopRef.current = scroller.scrollTop;

    // A partial first paint has artificial ends: neither the bottom nor an
    // edge of the window has been reached yet.
    if (partialRef.current) {
      const stillAtBottom =
        latest.current.follow &&
        initialAnchorRef.current.kind === "bottom" &&
        !scrolledUp &&
        (distance <= latest.current.atBottomThreshold || pinnedBottomDuringPartialRef.current);
      pinnedBottomDuringPartialRef.current = stillAtBottom;
      if (!stillAtBottom) {
        const previousKey = anchorRef.current[0]?.key;
        captureAnchor();
        const key = anchorRef.current[0]?.key;
        if (key && key !== previousKey) {
          callbacks.current.onTopItemChange(key);
        }
        // Reader scrolled up during the partial slice (including mid-transition):
        // clear `atBottomRef` to `null` (so `settle()` holds the anchor and the
        // post-expansion `sync()` still emits `onAtBottomChange(false)`), and
        // release the rest of the window immediately so scrolling up never hits
        // a fake ceiling.
        if (scrolledUp) {
          atBottomRef.current = null;
          startTransition(() => setFirstPaint(false));
        }
      }
      settledHeightRef.current = scroller.scrollHeight;
      return;
    }

    // Only scrolling up leaves the bottom. Content that grew since the last
    // settle (an image, the next row) would otherwise read as the reader
    // having left, and the bottom would stop being held.
    const wasAtBottom = atBottomRef.current === true || pinnedBottomDuringPartialRef.current;
    pinnedBottomDuringPartialRef.current = false;
    const atBottom =
      distance <= latest.current.atBottomThreshold || (wasAtBottom && !scrolledUp);
    if (atBottom !== atBottomRef.current) {
      atBottomRef.current = atBottom;
      callbacks.current.onAtBottomChange(atBottom);
    }

    // Compute `atBottom` BEFORE deciding whether to scan row rects so the very
    // first frame that leaves the bottom still captures an anchor immediately.
    // While actively pinned to the bottom with `follow`, `settle()` uses
    // `scrollTop = scrollHeight` directly and never reads `anchorRef`.
    if (!(latest.current.follow && atBottom)) {
      const previousKey = anchorRef.current[0]?.key;
      captureAnchor();
      const key = anchorRef.current[0]?.key;
      if (key && key !== previousKey) {
        callbacks.current.onTopItemChange(key);
      }
    }

    if (firstPaintRef.current && scrolledUp) {
      setFirstPaint(false);
    }

    settledHeightRef.current = scroller.scrollHeight;
    if (scroller.scrollTop <= latest.current.reachEdgeDistance) {
      callbacks.current.onReachTop();
    }
    if (distance <= latest.current.reachEdgeDistance) {
      callbacks.current.onReachBottom();
    }
  }, [captureAnchor, visibleScroller]);

  // Re-places the reader after content or viewport changed size. Runs before
  // paint (layout effect, ResizeObserver), so the intermediate layout is never
  // shown.
  const settle = useCallback(() => {
    const scroller = visibleScroller();
    if (!scroller) {
      return;
    }
    const toggled = toggledRef.current;
    if (toggled && scroller.scrollHeight !== settledHeightRef.current) {
      toggledRef.current = null;
      // Re-derived from the new geometry: grown content has left the bottom.
      atBottomRef.current = null;
      pinnedBottomDuringPartialRef.current = false;
    }
    const holdBottom =
      latest.current.follow &&
      (atBottomRef.current === true ||
        (pinnedBottomDuringPartialRef.current && initialAnchorRef.current.kind === "bottom"));
    if (holdBottom) {
      scroller.scrollTop = scroller.scrollHeight;
    } else {
      for (const anchor of anchorRef.current) {
        const row = findRow(anchor.key);
        if (!row) {
          continue;
        }
        const offset = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        const delta = offset - anchor.offset;
        if (delta !== 0) {
          scroller.scrollTop += delta;
        }
        break;
      }
    }
    if (toggled && toggledRef.current === null) {
      const top = scroller.getBoundingClientRect().top;
      const rect = toggled.getBoundingClientRect();
      if (rect.bottom <= top) {
        scroller.scrollTop += rect.top - top;
      }
    }
    sync();
  }, [findRow, sync, visibleScroller]);

  const handleClickCapture = useCallback(
    (event: MouseEvent) => {
      const toggle = (event.target as Element).closest<HTMLElement>("[aria-expanded]");
      if (!toggle || toggle.hasAttribute("aria-haspopup")) {
        return;
      }
      captureAnchor();
      toggledRef.current = toggle;
      // A toggle that changed nothing must not hold over to the next resize
      // (a live append at the bottom). A real toggle is settled by the
      // ResizeObserver of the next frame, which runs after its rAF callbacks.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (toggledRef.current === toggle) {
            toggledRef.current = null;
          }
        }),
      );
    },
    [captureAnchor],
  );

  // A scroll event can land between a size change and its ResizeObserver
  // pass; re-reading the anchor there would adopt the moved layout.
  const handleScroll = useCallback(() => {
    const scroller = visibleScroller();
    if (scroller && scroller.scrollHeight !== settledHeightRef.current) {
      settle();
    } else {
      sync();
    }
  }, [settle, sync, visibleScroller]);

  const scrollToKey = useCallback(
    (key: string, align: "start" | "center"): boolean => {
      const scroller = scrollerRef.current;
      const row = findRow(key);
      if (!scroller || !row) {
        return false;
      }
      const rowRect = row.getBoundingClientRect();
      const offset =
        align === "center" ? Math.max(0, (scroller.clientHeight - rowRect.height) / 2) : 0;
      scroller.scrollTop += rowRect.top - scroller.getBoundingClientRect().top - offset;
      sync();
      return true;
    },
    [findRow, sync],
  );

  useImperativeHandle(
    controlRef,
    () => ({
      scrollToBottom: () => {
        const scroller = scrollerRef.current;
        if (!scroller) {
          return;
        }
        scroller.scrollTop = scroller.scrollHeight;
        sync();
      },
      scrollToKey,
    }),
    [scrollToKey, sync],
  );

  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const anchor = initialAnchorRef.current;
    if (!scroller) {
      return;
    }
    if (anchor.kind === "key" && scrollToKey(anchor.key, anchor.align)) {
      return;
    }
    scroller.scrollTop = scroller.scrollHeight;
    sync();
  }, [scrollToKey, sync]);

  const mountedSettleRef = useRef(false);
  useLayoutEffect(() => {
    if (!mountedSettleRef.current) {
      mountedSettleRef.current = true;
      return;
    }
    settle();
  }, [rendered, settle]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!scroller || !content) {
      return;
    }
    const observer = new ResizeObserver(() => settle());
    observer.observe(scroller);
    observer.observe(content);
    return () => observer.disconnect();
  }, [settle]);

  return (
    <div
      ref={scrollerRef}
      data-message-scroller=""
      onScroll={handleScroll}
      onClickCapture={handleClickCapture}
      // Browser scroll anchoring would correct prepends a second time. Rubber
      // banding is off for the same reason: an iOS bounce still running when
      // older rows land pulls the corrected offset back to the top, which
      // loads the next page.
      style={{ overflowAnchor: "none", overscrollBehaviorY: "none" }}
      className={cn("overflow-y-auto outline-none", className)}
    >
      {/* Fewer rows than fill the viewport rest on the composer; the spare
      height sits above them and the header. */}
      <div ref={contentRef} className="flex min-h-full flex-col">
        {restAt === "bottom" ? <div aria-hidden className="flex-1" /> : null}
        {header}
        <div ref={rowsRef}>
          {rendered.map((item) => {
            const key = itemKey(item);
            return (
              <div key={key} data-scroller-key={key}>
                {renderItem(item)}
              </div>
            );
          })}
        </div>
        {footer}
      </div>
    </div>
  );
}
