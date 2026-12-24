// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientPlatform, ContextMenu, ContextMenuChoice } from "@silverhand/client";
import type { CachedMessage } from "@/features/channels/pending-message";
import { decodeMessageSeq } from "@silverhand/shared";
import { clearCurrentUser, setCurrentUserId } from "@/features/session/current-user";
import { setMessageLayoutMode } from "../hooks/use-message-layout-mode";
import {
  MessageActionsMenu,
  MessageContextMenu,
  menuSections,
} from "./message-context-menu";
import { MessageItem } from "./message-item";

const platformMock: { current: Partial<ClientPlatform> } = { current: {} };

vi.mock("@/platform", () => ({
  getPlatform: () => platformMock.current as ClientPlatform,
  getOptionalPlatform: () => platformMock.current as ClientPlatform,
}));

vi.mock("@/router", () => ({
  useNavActions: () => ({
    openAgentPanel: vi.fn(),
    openHumanPanel: vi.fn(),
  }),
}));

vi.mock("../mention-to-composer", () => ({
  useComposerTarget: () => "conv-1",
}));

type MediaState = { coarse: boolean; compact: boolean };

function installMatchMedia(initial: MediaState) {
  const state = { ...initial };
  const listeners = new Map<string, Set<() => void>>();

  const matchesFor = (query: string): boolean => {
    if (query === "(pointer: coarse)") return state.coarse;
    if (query === "(max-width: 767px)") return state.compact;
    if (query === "(any-hover: hover)") return !state.coarse;
    return false;
  };

  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      get matches() {
        return matchesFor(query);
      },
      addEventListener: (_type: string, cb: () => void) => {
        let set = listeners.get(query);
        if (!set) {
          set = new Set();
          listeners.set(query, set);
        }
        set.add(cb);
      },
      removeEventListener: (_type: string, cb: () => void) => {
        listeners.get(query)?.delete(cb);
      },
    }),
  });

  return {
    set(next: Partial<MediaState>) {
      Object.assign(state, next);
      act(() => {
        for (const set of listeners.values()) {
          for (const cb of set) cb();
        }
      });
    },
  };
}

function makeMessage(overrides: Partial<CachedMessage> = {}): CachedMessage {
  return {
    id: "msg-1",
    conversation_id: "conv-1",
    from_kind: "agent",
    from_agent_id: "agent-1",
    from_user_id: null,
    author: {
      status: "active",
      kind: "agent",
      id: "agent-1",
      name: "AgentOne",
      display_name: "Agent One",
      avatar_url: null,
      runtime: "claude",
    },
    content: "Hello selectable world",
    metadata: null,
    attachments: null,
    seq: decodeMessageSeq(1),
    created_at: 1_700_000_000_000,
    thread_root_id: null,
    linked_task: null,
    reactions: null,
    ...overrides,
  } as CachedMessage;
}

describe("Message text selection & actions menu (Option C, #task:147)", () => {
  let host: HTMLDivElement;
  let root: Root;
  let media: ReturnType<typeof installMatchMedia>;

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    media = installMatchMedia({ coarse: false, compact: false });
    platformMock.current = {};
    setCurrentUserId("user-me");
    setMessageLayoutMode("user-right");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    platformMock.current = {};
    clearCurrentUser();
  });

  it("removes Select text from menuSections and preserves all remaining actions", () => {
    const sections = menuSections({
      quoteReply: vi.fn(),
      replyInThread: vi.fn(),
      saved: false,
      onCopyMarkdown: vi.fn(),
      onToggleSave: vi.fn(),
      onShare: vi.fn(),
      onUnfollowThread: vi.fn(),
    });
    const ids = sections.flat().map((a) => a.id);
    expect(ids).not.toContain("select");
    expect(ids).toEqual(["quote-reply", "reply", "save", "unfollow", "copy", "share"]);
  });

  it("keeps message body natively selectable under pointer: coarse with zero legacy select-mode CSS", () => {
    const css = readFileSync(
      resolve(__dirname, "message-context-menu.css"),
      "utf8",
    );
    expect(css).not.toContain("user-select: none");
    expect(css).not.toContain("-webkit-touch-callout: none");
    expect(css).not.toContain("message-text-selecting");
    expect(css).not.toContain("message-context-trigger");
    expect(css).toContain("@media (pointer: coarse)");
    expect(css).toContain("[data-message-row] [data-message-body]");
    expect(css).toContain("user-select: text");
    expect(css).toContain("-webkit-touch-callout: default");

    const tsx = readFileSync(
      resolve(__dirname, "message-context-menu.tsx"),
      "utf8",
    );
    expect(tsx).not.toContain("message-text-selecting");
    expect(tsx).not.toContain("selectBody");
    expect(tsx).not.toContain("selectText");
    expect(tsx).not.toContain("selectionchange");
  });

  it("does not intercept contextmenu or attach touch callout suppression on coarse pointer (compact & wide)", async () => {
    for (const compact of [true, false]) {
      media.set({ coarse: true, compact });
      await act(async () => {
        root.render(
          React.createElement(MessageContextMenu, {
            trigger: React.createElement(
              "div",
              { "data-testid": "row" },
              React.createElement("div", { "data-message-body": "" }, "Native selectable text"),
            ),
            onCopyMarkdown: vi.fn(),
            onToggleSave: vi.fn(),
            onShare: vi.fn(),
          }),
        );
      });

      const row = host.querySelector('[data-testid="row"]') as HTMLElement;
      expect(row).toBeTruthy();
      expect(row.getAttribute("data-state")).toBeNull();
      expect(row.style.getPropertyValue("-webkit-touch-callout")).not.toBe("none");

      const evt = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      row.dispatchEvent(evt);
      expect(evt.defaultPrevented).toBe(false);
    }
  });

  it("preserves right-click context menu on fine pointer (both wide and narrow viewports)", async () => {
    for (const compact of [false, true]) {
      media.set({ coarse: false, compact });
      await act(async () => {
        root.render(
          React.createElement(MessageContextMenu, {
            trigger: React.createElement("div", { "data-testid": "row" }, "Desktop row"),
            onCopyMarkdown: vi.fn(),
          }),
        );
      });

      const row = host.querySelector('[data-testid="row"]') as HTMLElement;
      const evt = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      await act(async () => {
        row.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(true);
    }
  });

  it("renders MessageActionsMenu on confirmed click with reactions, scrollable max-height, and reachable first/last actions (and null when empty)", async () => {
    await act(async () => {
      root.render(React.createElement(MessageActionsMenu, {}));
    });
    expect(host.querySelector("[data-message-menu-trigger]")).toBeNull();

    const onQuoteReply = vi.fn();
    const onReplyInThread = vi.fn();
    const onToggleSave = vi.fn();
    const onCopyMarkdown = vi.fn();
    const onShare = vi.fn();
    const onReact = vi.fn();
    const onUnfollowThread = vi.fn();
    const onOpenChange = vi.fn();

    await act(async () => {
      root.render(
        React.createElement(MessageActionsMenu, {
          saved: false,
          onQuoteReply,
          onReplyInThread,
          onToggleSave,
          onCopyMarkdown,
          onShare,
          onReact,
          onUnfollowThread,
          onOpenChange,
        }),
      );
    });

    const trigger = host.querySelector("[data-message-menu-trigger]") as HTMLButtonElement;
    expect(trigger).toBeTruthy();

    // 1. Click-only assistive activation (no prior pointerdown) opens the menu.
    await act(async () => {
      trigger.click();
    });

    const menu = document.querySelector("[data-app-menu]") as HTMLElement | null;
    expect(menu).toBeTruthy();
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(menu?.className).toContain("max-h-[var(--radix-dropdown-menu-content-available-height)]");
    expect(menu?.className).toContain("overflow-y-auto");
    expect(menu?.className).toContain("overscroll-contain");
    expect(menu?.querySelector("[data-app-menu-reactions]")).toBeTruthy();

    const menuItems = Array.from(menu?.querySelectorAll('[role="menuitem"]') ?? []);
    const labels = menuItems.map((el) => el.textContent?.trim());
    expect(labels).not.toContain("Select text");
    expect(labels).not.toContain("选择文本");

    // Verify both first action (Quote reply) and last action (Share) are present and invokable.
    const firstAction = menuItems.find(
      (el) => el.textContent?.includes("Quote reply") || el.textContent?.includes("引用回复"),
    ) as HTMLElement | undefined;
    const lastAction = menuItems.find(
      (el) => el.textContent?.includes("Share") || el.textContent?.includes("分享"),
    ) as HTMLElement | undefined;
    expect(firstAction).toBeTruthy();
    expect(lastAction).toBeTruthy();

    await act(async () => {
      lastAction?.click();
    });
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-app-menu]")).toBeNull();

    // Re-open via click-only and invoke first action.
    await act(async () => {
      trigger.click();
    });
    const reopenFirst = Array.from(
      document.querySelectorAll('[data-app-menu] [role="menuitem"]'),
    ).find(
      (el) => el.textContent?.includes("Quote reply") || el.textContent?.includes("引用回复"),
    ) as HTMLElement | undefined;
    await act(async () => {
      reopenFirst?.click();
    });
    expect(onQuoteReply).toHaveBeenCalledTimes(1);
  });

  it("does not open on pointerdown, avoids double-toggle on normal tap, and ignores swipe/scroll gestures from the trigger", async () => {
    const onOpenChange = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(MessageActionsMenu, {
          onCopyMarkdown: vi.fn(),
          onShare: vi.fn(),
          onOpenChange,
        }),
      );
    });

    const trigger = host.querySelector("[data-message-menu-trigger]") as HTMLButtonElement;

    // Swipe/scroll starting on `⋯` (pointerdown -> pointermove > 10px -> pointercancel): must never open.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 1,
          clientX: 320,
          clientY: 200,
        }),
      );
    });
    expect(document.querySelector("[data-app-menu]")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 1,
          clientX: 320,
          clientY: 228,
        }),
      );
      trigger.dispatchEvent(
        new PointerEvent("pointercancel", { bubbles: true, pointerId: 1 }),
      );
    });
    expect(document.querySelector("[data-app-menu]")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Drag gesture that still synthesizes pointerup + click: must not open.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 2,
          clientX: 320,
          clientY: 200,
        }),
      );
      trigger.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerId: 2,
          clientX: 320,
          clientY: 225,
        }),
      );
      trigger.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 2,
          clientX: 320,
          clientY: 225,
        }),
      );
      trigger.click();
    });
    expect(document.querySelector("[data-app-menu]")).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();

    // Normal tap (pointerdown -> pointerup -> click): opens exactly once without double-toggling.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 3,
          clientX: 320,
          clientY: 200,
        }),
      );
    });
    expect(document.querySelector("[data-app-menu]")).toBeNull();

    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 3,
          clientX: 322,
          clientY: 202,
        }),
      );
      trigger.click();
    });
    expect(document.querySelector("[data-app-menu]")).toBeTruthy();
    expect(onOpenChange.mock.calls).toEqual([[true]]);

    // Tapping trigger again while open closes cleanly without re-opening.
    await act(async () => {
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          pointerId: 4,
          clientX: 320,
          clientY: 200,
        }),
      );
      trigger.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          pointerId: 4,
          clientX: 320,
          clientY: 200,
        }),
      );
      trigger.click();
    });
    expect(document.querySelector("[data-app-menu]")).toBeNull();
    expect(onOpenChange.mock.calls).toEqual([[true], [false]]);
  });

  it("caps compact menu height to Radix available height with vertical scroll and removes unused AppContextMenuReactions", () => {
    const mobileCss = readFileSync(
      resolve(__dirname, "../../../styles/mobile.css"),
      "utf8",
    );
    expect(mobileCss).toContain("--radix-dropdown-menu-content-available-height");
    expect(mobileCss).toContain("overflow-y: auto;");
    expect(mobileCss).toContain("overscroll-behavior: contain;");

    const appMenuTsx = readFileSync(
      resolve(__dirname, "../../../components/menus/app-context-menu.tsx"),
      "utf8",
    );
    expect(appMenuTsx).not.toContain("AppContextMenuReactions");
  });

  it("routes MessageActionsMenu click to native contextMenu when capability is provided", async () => {
    const onCopyMarkdown = vi.fn();
    const show = vi.fn<(menu: ContextMenu) => Promise<ContextMenuChoice | null>>(async () => ({
      kind: "item",
      id: "copy",
    }));
    platformMock.current = {
      contextMenu: { show },
    };

    await act(async () => {
      root.render(
        React.createElement(MessageActionsMenu, {
          onCopyMarkdown,
          onReact: vi.fn(),
        }),
      );
    });

    const trigger = host.querySelector("[data-message-menu-trigger]") as HTMLButtonElement;
    await act(async () => {
      trigger.click();
    });

    expect(show).toHaveBeenCalledTimes(1);
    const payload = show.mock.calls[0]?.[0];
    expect(payload).toBeDefined();
    expect(payload!.sections.flat().map((a) => a.id)).toEqual(["copy"]);
    expect(onCopyMarkdown).toHaveBeenCalledTimes(1);
  });

  it("shows explicit menu trigger outside [data-message-body] on own/other head & continuation rows under touch (compact & wide), hides on pending/selectionMode/mouse", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });

    const ownMessage = makeMessage({
      id: "msg-own-1",
      from_kind: "user",
      from_agent_id: null,
      from_user_id: "user-me",
      author: {
        status: "active",
        kind: "user",
        id: "user-me",
        name: "me",
        display_name: "Me",
        avatar_url: null,
        runtime: null,
      },
      content: "Own continuation message",
    });

    const renderItem = async (
      message: CachedMessage,
      extra: Partial<React.ComponentProps<typeof MessageItem>> = {},
    ) => {
      await act(async () => {
        root.render(
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(MessageItem, {
              message,
              conversationId: "conv-1",
              agentsById: new Map(),
              agentsByName: new Map(),
              channelsByName: new Map(),
              onCopyMarkdown: vi.fn(),
              onSave: vi.fn(),
              onShare: vi.fn(),
              onStartThread: vi.fn(),
              ...extra,
            }),
          ),
        );
      });
    };

    // Touch + compact AND touch + wide: every committed row shape gets the explicit button outside [data-message-body]
    for (const compact of [true, false]) {
      media.set({ coarse: true, compact });
      for (const [message, continuesPrevious] of [
        [makeMessage(), false],
        [makeMessage({ id: "msg-2" }), true],
        [ownMessage, false],
        [ownMessage, true],
      ] as const) {
        await renderItem(message, { continuesPrevious });
        const trigger = host.querySelector("[data-message-menu-trigger]");
        const body = host.querySelector("[data-message-body]");
        expect(trigger).toBeTruthy();
        expect(body).toBeTruthy();
        expect(body?.contains(trigger)).toBe(false);
        const row = host.querySelector("[data-message-row]") as HTMLElement;
        expect(row.getAttribute("data-state")).toBeNull();
      }
    }

    // Pending optimistic row under touch: no dead trigger button
    media.set({ coarse: true, compact: true });
    await renderItem(
      makeMessage({
        id: "pending-1",
        seq: undefined,
        pending: true,
      } as unknown as Partial<CachedMessage>),
    );
    expect(host.querySelector("[data-message-menu-trigger]")).toBeNull();

    // Multi-select mode under touch: trigger hidden while checkboxes are active
    await renderItem(ownMessage, { selectionMode: true, onToggleSelected: vi.fn() });
    expect(host.querySelector("[data-message-menu-trigger]")).toBeNull();

    // Fine pointer (both wide and narrow): no touch trigger button, right-click menu active
    for (const compact of [false, true]) {
      media.set({ coarse: false, compact });
      await renderItem(ownMessage, { continuesPrevious: true });
      expect(host.querySelector("[data-message-menu-trigger]")).toBeNull();
      const row = host.querySelector("[data-message-row]") as HTMLElement;
      const evt = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      await act(async () => {
        row.dispatchEvent(evt);
      });
      expect(evt.defaultPrevented).toBe(true);
    }
  });
});
