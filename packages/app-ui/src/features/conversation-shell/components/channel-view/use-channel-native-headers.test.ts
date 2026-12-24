// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const iconMarkupSpy = vi.fn((_icon: unknown) => "<svg/>");
let mockHasChannelHeader = false;
let mockNativeBarAvailable = false;

vi.mock("@/platform", () => ({
  getPlatform: () => (mockHasChannelHeader ? { channelHeader: {} } : {}),
}));

vi.mock("@/components/layout/native-page-bar", () => ({
  iconMarkup: (icon: unknown) => iconMarkupSpy(icon),
  useNativeBarPlatform: () => mockNativeBarAvailable,
  useNativeBar: () => ({ active: mockNativeBarAvailable, clearance: null }),
}));

vi.mock("./channel-native-header-members", () => ({
  NativeAddMemberPickerSync: () => null,
  useNativeHeaderMembers: () => ({ members: [], overflowCount: 0 }),
}));

vi.mock("@/components/layout/native-channel-header", () => ({
  NativeChannelHeader: () => null,
}));

vi.mock("@/features/agents/hooks/avatar-hooks", () => ({
  useAgentAvatarObjectUrls: () => new Map(),
}));

vi.mock("@/features/users/avatar-hooks", () => ({
  useUserAvatarObjectUrls: () => new Map(),
}));

import {
  useChannelNativeHeaders,
  type UseChannelNativeHeadersInput,
} from "./use-channel-native-headers";

function makeInput(
  overrides: Partial<UseChannelNativeHeadersInput> = {},
): UseChannelNativeHeadersInput {
  return {
    compact: true,
    conversationId: "conv-1",
    conversationTitle: "General",
    showThreadHeader: false,
    parentTitle: null,
    headerIdentity: "channel_hash",
    counterpart: null,
    canOpenSettings: true,
    settingsActive: false,
    isArchived: false,
    closed: false,
    findAvailable: true,
    allowMemberEffects: true,
    hasFollowedThreadUnread: false,
    threadsListActive: false,
    filesListActive: false,
    closeLabel: "Close",
    viewTabsShown: true,
    tabs: [{ kind: "chat" }, { kind: "tasks" }],
    activeTabKey: "chat",
    setActiveTab: () => {},
    closeTab: () => {},
    reorderTabs: () => {},
    addablePanels: ["threads", "attachments"],
    hasRosterTarget: false,
    channelAgentRuntime: undefined,
    addMemberWorkspaceId: null,
    anchorMessageId: null,
    openChannelSearch: () => {},
    onToggleThreadsList: () => {},
    onToggleFilesList: () => {},
    onAddPanel: () => {},
    onOpenChannelSettings: () => {},
    onCloseChannelSettings: () => {},
    onOpenAgentPanel: () => {},
    onOpenHumanPanel: () => {},
    ...overrides,
  };
}

describe("useChannelNativeHeaders (#151)", () => {
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    iconMarkupSpy.mockClear();
    mockHasChannelHeader = false;
    mockNativeBarAvailable = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips iconMarkup (renderToStaticMarkup) when neither compact nor wide native header is active, and keeps hook order stable across capability toggles", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let latestResult: ReturnType<typeof useChannelNativeHeaders> | null = null;

    function Harness({ input }: { input: UseChannelNativeHeadersInput }) {
      latestResult = useChannelNativeHeaders(input);
      return null;
    }

    try {
      await act(async () =>
        root.render(React.createElement(Harness, { input: makeInput({ compact: true }) })),
      );
      expect(latestResult!.anyNative).toBe(false);
      expect(latestResult!.chrome).toBeNull();
      expect(iconMarkupSpy).not.toHaveBeenCalled();

      // Flip to wide native header on the same mounted component -> hooks order remains valid and icons compute.
      mockHasChannelHeader = true;
      await act(async () =>
        root.render(React.createElement(Harness, { input: makeInput({ compact: false }) })),
      );
      expect(latestResult!.wideNative).toBe(true);
      expect(latestResult!.anyNative).toBe(true);
      expect(iconMarkupSpy).toHaveBeenCalled();

      // Flip back to Android/web mode -> no hook mismatch.
      iconMarkupSpy.mockClear();
      mockHasChannelHeader = false;
      await act(async () =>
        root.render(React.createElement(Harness, { input: makeInput({ compact: true }) })),
      );
      expect(latestResult!.anyNative).toBe(false);
      expect(iconMarkupSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
