// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appShell as enAppShell } from "@/lib/i18n/messages/en/app-shell";
import { appShell as zhAppShell } from "@/lib/i18n/messages/zh/app-shell";

const mockClient = {
  getConnectionPolicy: vi.fn(() =>
    Promise.resolve({
      remote_only: true,
      allow_insecure_remote: false,
      default_server_url: "https://silverhand.taobao.net",
    }),
  ),
  getConnectionInfo: vi.fn(() =>
    Promise.resolve({ url: "https://silverhand.taobao.net", mode: "remote" as const }),
  ),
  getServerInfo: vi.fn(() => Promise.reject(new Error("offline"))),
  saveServerConnectionProfile: vi.fn(() =>
    Promise.resolve({
      ok: true as const,
      profile: { server_url: "https://alt.example.test" },
    }),
  ),
  getAuthState: vi.fn(),
  getBackendInfo: vi.fn(),
  backendRequest: vi.fn(),
  backendUpload: vi.fn(),
  signup: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  onShutdownProgress: vi.fn(() => () => {}),
  onEpochUpdateRequired: vi.fn(() => () => {}),
  onAppearanceUpdated: vi.fn(() => () => {}),
  onNavigateSettings: vi.fn(() => () => {}),
  onBackendInfoUpdated: vi.fn(() => () => {}),
  getAppearance: vi.fn(() => Promise.resolve({ theme: "studio-light" })),
  setAppearance: vi.fn(),
  revokeHost: vi.fn(),
};

vi.mock("@/platform", () => ({
  getPlatform: () => ({ client: mockClient }),
}));

vi.mock("@/features/app-update/app-update-dialog", () => ({
  AppUpdateDialog: () => React.createElement("span", { "data-app-update-dialog": "" }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.appendChild(host);
  mockClient.getAuthState.mockReset();
  mockClient.getAuthState.mockReturnValue(new Promise(() => {}));
  mockClient.saveServerConnectionProfile.mockClear();
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root?.unmount();
    });
    root = null;
  }
  host.remove();
  vi.useRealTimers();
});

describe("BackendUnreachableGate & startup connecting timeline (#136)", () => {
  it("0–2s shows Brandmark + GridLoaderIcon without caption, 2–8s shows connecting hint, ≥8s switches to offline gate with zero input/form", async () => {
    const { App } = await import("@/app");
    const { AppOptionsContext } = await import("@/app-options");
    const { SESSION_CONNECTING_HINT_MS, SESSION_CONNECTING_TIMEOUT_MS } = await import(
      "./backend-unreachable-gate"
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["server-environment"], {
      url: "https://silverhand.taobao.net",
      mode: "remote",
      features: null,
    });

    await act(async () => {
      root = createRoot(host);
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(
            AppOptionsContext.Provider,
            { value: { loginFirst: true, showServerAddress: true } },
            React.createElement(App),
          ),
        ),
      );
    });

    // 0–2s: brand + GridLoaderIcon only, no visible connecting hint, zero input/form.
    expect(host.querySelector('[data-gate="connecting"]')).not.toBeNull();
    expect(host.querySelector("[data-connecting-hint]")).toBeNull();
    expect(host.querySelector('[data-gate="backend-unreachable"]')).toBeNull();
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);

    // At 2s: connecting caption appears.
    await act(async () => {
      vi.advanceTimersByTime(SESSION_CONNECTING_HINT_MS);
    });
    expect(host.querySelector('[data-gate="connecting"]')).not.toBeNull();
    expect(host.querySelector("[data-connecting-hint]")).not.toBeNull();
    expect(host.querySelector('[data-gate="backend-unreachable"]')).toBeNull();

    // At 8s: transitions to offline gate with clickable retry and zero input/form.
    await act(async () => {
      vi.advanceTimersByTime(SESSION_CONNECTING_TIMEOUT_MS - SESSION_CONNECTING_HINT_MS);
    });
    expect(host.querySelector('[data-gate="backend-unreachable"]')).not.toBeNull();
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);
    const retryBtn = host.querySelector<HTMLButtonElement>("[data-offline-retry]");
    expect(retryBtn).not.toBeNull();
    expect(retryBtn?.disabled).toBe(false);
  });

  it("early backend_unreachable resolves immediately before 8s without waiting for timeout", async () => {
    const { App } = await import("@/app");
    const { AppOptionsContext } = await import("@/app-options");

    mockClient.getAuthState.mockResolvedValue({
      status: "backend_unreachable",
      server_url: "https://silverhand.taobao.net",
      message: "connect ECONNREFUSED",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["server-environment"], {
      url: "https://silverhand.taobao.net",
      mode: "remote",
      features: null,
    });

    await act(async () => {
      root = createRoot(host);
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(
            AppOptionsContext.Provider,
            { value: { loginFirst: true, showServerAddress: true } },
            React.createElement(App),
          ),
        ),
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(host.querySelector('[data-gate="backend-unreachable"]')).not.toBeNull();
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);
  });

  it("supports retry, collapsible technical details, inline server editor open/cancel/Escape, and keyboard/ARIA semantics", async () => {
    const { BackendUnreachableGate } = await import("./backend-unreachable-gate");
    const onRetry = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["server-environment"], {
      url: "https://silverhand.taobao.net",
      mode: "remote",
      features: null,
    });

    await act(async () => {
      root = createRoot(host);
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(BackendUnreachableGate, {
            serverUrl: "https://silverhand.taobao.net",
            message: "Error: connect ECONNREFUSED 127.0.0.1:443",
            showServerAddress: true,
            onRetry,
          }),
        ),
      );
    });

    // Default offline state: zero input/form (including hidden controls), proper ARIA landmark & note.
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);
    const section = host.querySelector('[data-gate="backend-unreachable"]');
    expect(section?.getAttribute("aria-labelledby")).toBe("offline-gate-title");
    expect(host.querySelector('[role="note"]')).not.toBeNull();
    expect(host.querySelector("[data-offline-host-chip]")?.textContent).toContain(
      "silverhand.taobao.net",
    );

    // Retry button triggers onRetry.
    const retryBtn = host.querySelector<HTMLButtonElement>("[data-offline-retry]");
    await act(async () => {
      retryBtn?.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);

    // Technical details starts expanded by default (raw error visible) and collapses on toggle.
    const detailsToggle = host.querySelector<HTMLButtonElement>("[data-offline-details-toggle]");
    expect(detailsToggle?.getAttribute("aria-expanded")).toBe("true");
    const detailsPanel = host.querySelector("#offline-technical-details");
    expect(detailsPanel?.textContent).toContain("BACKEND_UNREACHABLE");
    expect(detailsPanel?.textContent).toContain("ECONNREFUSED");
    await act(async () => {
      detailsToggle?.click();
    });
    expect(detailsToggle?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("#offline-technical-details")).toBeNull();

    // Change server explicitly opens inline form; Escape closes it back to zero input/form.
    const changeBtn = host.querySelector<HTMLButtonElement>("[data-offline-secondary-action]");
    await act(async () => {
      changeBtn?.click();
    });
    const editorForm = host.querySelector<HTMLFormElement>("[data-offline-server-editor]");
    expect(editorForm).not.toBeNull();
    expect(host.querySelector<HTMLInputElement>("#offline-server-address")?.value).toBe(
      "https://silverhand.taobao.net",
    );

    await act(async () => {
      editorForm?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector("[data-offline-server-editor]")).toBeNull();
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);
  });

  it("distinguishes unconfigured server ('Select a server first.') from unreachable server and keeps raw error verbatim", async () => {
    const { BackendUnreachableGate } = await import("./backend-unreachable-gate");
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["server-environment"], { url: "", mode: "remote", features: null });

    await act(async () => {
      root = createRoot(host);
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: qc },
          React.createElement(BackendUnreachableGate, {
            serverUrl: "",
            message: "Select a server first.",
            showServerAddress: true,
            onRetry: vi.fn(),
          }),
        ),
      );
    });

    const section = host.querySelector('[data-gate="backend-unreachable"]');
    expect(section?.getAttribute("data-offline-mode")).toBe("unconfigured");
    expect(host.querySelector("#offline-gate-title")?.textContent).toBe("No server configured");
    expect(host.querySelector("[data-offline-reassurance]")).toBeNull();
    expect(host.querySelector("[data-offline-configure-server]")).not.toBeNull();
    expect(host.querySelectorAll("input").length).toBe(0);
    expect(host.querySelectorAll("form").length).toBe(0);

    // Technical details defaults to expanded with verbatim raw error under Raw message.
    const toggle = host.querySelector<HTMLButtonElement>("[data-offline-details-toggle]");
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const detailsText = host.querySelector("#offline-technical-details")?.textContent ?? "";
    expect(detailsText).toContain("SERVER_NOT_CONFIGURED");
    expect(detailsText).toContain("Raw message");
    expect(detailsText).toContain("Select a server first.");
  });

  it("exports all approved zh and en unreachable copy subkeys", () => {
    const keys = [
      "connecting",
      "title",
      "description",
      "reassurance",
      "unconfiguredTitle",
      "unconfiguredDescription",
      "setServer",
      "retry",
      "retrying",
      "changeServer",
      "details",
      "rawDetailLabel",
    ] as const;
    for (const key of keys) {
      expect(enAppShell.unreachable[key]).toBeTruthy();
      expect(zhAppShell.unreachable[key]).toBeTruthy();
    }
    expect(zhAppShell.unreachable.title).toBe("暂时连不上服务器");
    expect(zhAppShell.unreachable.unconfiguredTitle).toBe("未设置服务器");
    expect(zhAppShell.unreachable.reassurance).toBe("你的登录状态和聊天记录完好保留，并未退出。");
    expect(enAppShell.unreachable.title).toBe("Can't reach the server");
  });
});
