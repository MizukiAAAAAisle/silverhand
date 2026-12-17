// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { initializeThemePersistence } from "@/features/appearance/use-appearance";
import { MemoryRouter } from "react-router-dom";
import { SettingsShell } from "./settings-shell";

vi.mock("@/platform", () => ({ getPlatform: () => ({}) }));
vi.mock("@/router", () => ({ useNav: () => ({ go: () => undefined }) }));
vi.mock("@/navigation/layout", () => ({ useCompactLayout: () => true }));
vi.mock("@/features/changelog/use-changelogs", () => ({ useChangelogEnabled: () => false }));
vi.mock("./components/changelog-pane", () => ({ ChangelogPane: () => null }));
vi.mock("@/components/layout/pane-shell", () => ({
  PaneHeader: () => null,
  PaneShell: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("./components/connection-pane", () => ({ ConnectionPane: () => null }));
vi.mock("./components/about-pane", () => ({ AboutPane: () => null }));
vi.mock("./components/viewer-profile-editor", () => ({ ViewerProfileEditor: () => null }));

it("keeps the old theme selected until the Settings choice is confirmed by the native store", async () => {
  const appearanceKey = "silverhand:appearance";
  const initialTheme = document.documentElement.dataset.theme;
  const initialPersistence = document.documentElement.dataset.themePersistence;
  const previousAppearance = localStorage.getItem(appearanceKey);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let confirm!: () => void;
  const nativeSave = new Promise<void>((resolve) => {
    confirm = resolve;
  });
  const saveTheme = vi.fn(() => nativeSave);
  const route = "/settings?settingsSection=appearance";
  const findTheme = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find(
      (tile) => tile.textContent?.trim() === name,
    );

  try {
    await initializeThemePersistence({ getTheme: async () => "iris", saveTheme });
    await act(async () => {
      root.render(
        createElement(MemoryRouter, {
          initialEntries: [route],
          future: { v7_startTransition: true, v7_relativeSplatPath: true },
          children: createElement(SettingsShell),
        }),
      );
    });
    const previous = findTheme("Iris")!;
    const glass = findTheme("Glass")!;
    expect(previous.getAttribute("aria-checked")).toBe("true");
    expect(saveTheme).not.toHaveBeenCalled();

    await act(async () => glass.click());
    expect(saveTheme).toHaveBeenCalledExactlyOnceWith("glass");
    expect(document.documentElement.dataset.themePersistence).toBe("pending");
    expect(document.documentElement.dataset.theme).toBe("iris");
    expect(previous.getAttribute("aria-checked")).toBe("true");
    expect(glass.getAttribute("aria-checked")).toBe("false");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("正在保存");

    await act(async () => confirm());
    expect(document.documentElement.dataset.themePersistence).toBe("confirmed");
    expect(document.documentElement.dataset.theme).toBe("glass");
    expect(glass.getAttribute("aria-checked")).toBe("true");
    expect(host.querySelector('[role="status"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem(appearanceKey)!).theme).toBe("glass");
  } finally {
    await act(async () => {
      confirm();
      root.unmount();
    });
    host.remove();
    if (previousAppearance === null) localStorage.removeItem(appearanceKey);
    else localStorage.setItem(appearanceKey, previousAppearance);
    if (initialTheme === undefined) delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = initialTheme;
    if (initialPersistence === undefined) delete document.documentElement.dataset.themePersistence;
    else document.documentElement.dataset.themePersistence = initialPersistence;
    vi.unstubAllGlobals();
  }
});
