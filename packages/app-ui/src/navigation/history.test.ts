import { describe, expect, it } from "vitest";
import { parentUrl } from "./history";
import { NavigationStore } from "./store";
import { resolveNavigationTarget } from "@/router";
describe("navigation targets", () => {
  it.each([
    ["/chat/w/w/c/c?pane=threads.r&pane=files", "/chat/w/w/c/c?pane=threads.r"],
    ["/chat/w/w/c/c?pane=threads.r", "/chat/w/w/c/c?pane=threads"],
    ["/chat/w/w/c/c?pane=threads", "/chat/w/w/c/c"],
    ["/chat/w/w/c/c?pane=settings.members", "/chat/w/w/c/c?pane=settings"],
    ["/chat/w/w/c/c", "/chat"],
    ["/chat/w/w?pane=settings", "/chat/w/w"],
    ["/chat/w/w", null],
    ["/chat/saved", "/chat"],
    ["/chat/search", "/chat"],
    ["/chat/search?conversation=c1&scopeLabel=general&scopeKind=channel", "/chat"],
    ["/activity/d/c", "/activity"],
    ["/members/u/person", "/members"],
    ["/settings?settingsSection=archived", "/settings"],
    ["/settings?settingsSection=connection", "/settings"],
    ["/computers?computer=host", "/computers"],
    ["/settings", "/me"],
    ["/me", null],
    ["/chat", null],
  ])("deep link %s has a safe parent", (url, parent) => expect(parentUrl(url!)).toBe(parent));
  it("one semantic target preserves the current activity placement", () => {
    expect(
      resolveNavigationTarget({ kind: "thread", rootMessageId: "r" }, "/activity/d/c", ""),
    ).toBe("/activity/d/c?pane=threads.r");
    expect(resolveNavigationTarget({ kind: "attachments" }, "/chat/d/c", "?pane=threads.r")).toBe(
      "/chat/d/c?pane=threads.r&pane=files",
    );
  });

  it("unwinds Settings → Archived → archived channel back to Me without touching Chat", () => {
    const store = new NavigationStore("/me");
    const url = () => {
      const { location } = store.getSnapshot();
      return location.pathname + location.search;
    };
    store.go("/settings");
    store.go("/settings?settingsSection=archived");
    store.go("/chat/w/ws-1/c/ch-archived");
    expect(store.getSnapshot().tab).toBe("me");
    expect(url()).toBe("/chat/w/ws-1/c/ch-archived");

    store.back();
    expect(url()).toBe("/settings?settingsSection=archived");
    store.back();
    expect(url()).toBe("/settings");
    store.back();
    expect(url()).toBe("/me");
    expect(store.getSnapshot().canBack).toBe(false);

    store.selectTab("chat");
    store.go("/chat/search");
    store.back();
    expect(url()).toBe("/chat");
    store.go("/chat/saved");
    store.back();
    expect(url()).toBe("/chat");
    expect(store.getSnapshot().canBack).toBe(false);
  });
});
