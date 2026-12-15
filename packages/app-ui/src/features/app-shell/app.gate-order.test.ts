vi.mock("@/platform", () => ({ getPlatform: () => ({ client: silverhand }) }));
// Marker stand-in: the real dialog renders through a portal, absent from static markup.
vi.mock("@/features/app-update/app-update-dialog", () => ({
  AppUpdateDialog: () => React.createElement("span", { "data-app-update-dialog": "" }),
}));
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BackendUnreachable, SetupRequired, ViewerState } from "../session/hooks";

// Copy-free gate discriminators. Each is a structural or data signal
// that does NOT depend on user-facing wording or iconography, so copy
// edits never break this pin (the whole point of the rewrite).
//
//   - Connecting skeleton: `data-gate="connecting"` with zero form/input tags.
//   - Unreachable: `data-gate="backend-unreachable"` with zero form/input tags.
//   - Registration gate: the email + password form fields, with the
//     `autocomplete` mode distinguishing signup (new-password) from
//     login (current-password).
const SIG_CONNECTING_GATE = 'data-gate="connecting"';
const SIG_UNREACHABLE_GATE = 'data-gate="backend-unreachable"';
const SIG_REG_EMAIL_FIELD = 'type="email"';
const SIG_REG_PASSWORD_FIELD = 'type="password"';
const SIG_REG_SIGNUP_AUTOCOMPLETE = 'autoComplete="new-password"';
const SIG_REG_LOGIN_AUTOCOMPLETE = 'autoComplete="current-password"';

// Minimal silverhand stub. app.tsx pulls in many components that
// reference `window.silverhand.*` at module-evaluation time
// (preload-typed methods exposed by the preload bridge). We stub
// the whole `window` object so any unsolicited access surfaces as
// `silverhand.<method> is not a function` rather than `undefined`.
const silverhand = {
  getConnectionPolicy: vi.fn(() =>
    Promise.resolve({
      remote_only: false,
      allow_insecure_remote: false,
      default_server_url: "",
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
  getAppearance: vi.fn(() => Promise.resolve({ theme: "system" })),
  setAppearance: vi.fn(),
  revokeHost: vi.fn(),
};

async function renderApp(
  viewer: ViewerState | undefined,
  showServerAddress = false,
  signupEnabled = true,
): Promise<string> {
  // Late-import so the silverhand stub is installed before app.tsx is
  // evaluated. app.tsx pulls in `useAppearance` and a handful of
  // module-scope `useQuery` consumers; they call into
  // `window.silverhand.*` lazily, but a bare top-of-file `import` would
  // still evaluate them before `vi.stubGlobal` ran.
  const { AppRoot } = await import("@/app");
  const { AppOptionsContext } = await import("@/app-options");
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (viewer !== undefined) qc.setQueryData(["me"], viewer);
  qc.setQueryData(["server-environment"], {
    url: "https://server.example.test",
    mode: "remote",
    features: {
      signup_enabled: signupEnabled,
      password_recovery_enabled: false,
      account_deletion_enabled: false,
    },
  });
  return renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client: qc },
      React.createElement(
        AppOptionsContext.Provider,
        { value: { showServerAddress } },
        React.createElement(AppRoot),
      ),
    ),
  );
}

beforeEach(() => {
  // Default getAuthState mock: never resolves — important for the
  // loading branch where we deliberately want `viewer.data` to stay
  // undefined. Individual tests primed via `qc.setQueryData(['me'], ...)`
  // bypass queryFn entirely.
  silverhand.getAuthState.mockReturnValue(new Promise(() => {}));

  // localStorage is touched by app.tsx (last-channel maps). Stub a
  // tiny in-memory shim so module-level hydration doesn't throw.
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  silverhand.getAuthState.mockReset();
});

describe("app.tsx gate ordering (D4.a Commit 6 part 2)", () => {
  it("loading branch: viewer.data is undefined → renders quiet connecting skeleton with no input/form", async () => {
    const html = await renderApp(undefined);
    expect(html).toContain(SIG_CONNECTING_GATE);
    expect(html).not.toContain(SIG_REG_EMAIL_FIELD);
    expect(html).not.toMatch(/<input\b/i);
    expect(html).not.toMatch(/<form\b/i);
  });

  it("backend_unreachable branch: renders offline gate with zero input/form and keeps server switch action", async () => {
    const viewer: BackendUnreachable = {
      backend_unreachable: true,
      server_url: "https://down.example.test",
      message: "connect ECONNREFUSED 127.0.0.1:443",
    };
    const html = await renderApp(viewer);
    expect(html).toContain(SIG_UNREACHABLE_GATE);
    expect(html).toContain("down.example.test");
    expect(html).toContain("data-offline-retry=");
    expect(html).toContain('aria-label="Change server"');
    // Anti-misidentification guard (#136): default offline DOM must never render login/form inputs.
    expect(html).not.toMatch(/<input\b/i);
    expect(html).not.toMatch(/<form\b/i);
    expect(html).not.toContain(SIG_REG_EMAIL_FIELD);
    expect(html).not.toContain(SIG_REG_LOGIN_AUTOCOMPLETE);
    expect(html).not.toContain(SIG_REG_SIGNUP_AUTOCOMPLETE);
  });

  it("registration_required (signup enabled) branch: RegistrationGate renders the signup form", async () => {
    const viewer: SetupRequired = {
      registration_required: true,
      suggested_name: "",
    };
    const html = await renderApp(viewer);
    expect(html).toContain(SIG_REG_EMAIL_FIELD);
    expect(html).toContain(SIG_REG_PASSWORD_FIELD);
    // Signup mode wires the password field(s) to the new-password
    // autocomplete; login mode would use current-password.
    expect(html).toContain(SIG_REG_SIGNUP_AUTOCOMPLETE);
    expect(html).not.toContain(SIG_UNREACHABLE_GATE);
  });

  it("registration_required (signup disabled) branch: RegistrationGate renders the login form (current-password, no new-password)", async () => {
    const viewer: SetupRequired = {
      registration_required: true,
      suggested_name: "",
    };
    const html = await renderApp(viewer, false, false);
    expect(html).toContain(SIG_REG_EMAIL_FIELD);
    expect(html).toContain(SIG_REG_LOGIN_AUTOCOMPLETE);
    // Login mode suppresses the new-password (signup/confirm) wiring.
    expect(html).not.toContain(SIG_REG_SIGNUP_AUTOCOMPLETE);
    expect(html).not.toContain(SIG_UNREACHABLE_GATE);
  });

  it("authenticated viewer branch: enters the registered app shell without offline or login gates", async () => {
    const viewer = {
      id: "usr_normal_1",
      name: "miaomi",
      display_name: "Miaomi",
      email: "miaomi@example.test",
      avatar_url: null,
      created_at: 1700000000000,
      updated_at: 1700000000000,
    } as unknown as ViewerState;
    const html = await renderApp(viewer);
    expect(html).not.toContain(SIG_CONNECTING_GATE);
    expect(html).not.toContain(SIG_UNREACHABLE_GATE);
    expect(html).not.toContain(SIG_REG_EMAIL_FIELD);
    expect(html).not.toContain('data-gate="update-required"');
  });

  it("GATE ORDER (Cindy P1-2): synthetic ViewerState satisfying BOTH backend_unreachable AND registration_required renders the offline gate, not the login form", async () => {
    // This payload should never appear on the wire — the IPC only
    // emits one arm at a time. The synthetic case here is the
    // load-bearing regression bait: if a future edit flipped the
    // `isBackendUnreachable` and `isRegistrationRequired` checks in
    // app.tsx, this test would fail by rendering the registration
    // form instead of the unreachable gate.
    const synthetic = {
      backend_unreachable: true,
      server_url: "https://down.example.test",
      message: "mixed",
      registration_required: true,
      suggested_name: "",
    } as unknown as ViewerState;
    const html = await renderApp(synthetic);
    expect(html).toContain(SIG_UNREACHABLE_GATE);
    expect(html).not.toMatch(/<input\b/i);
    expect(html).not.toMatch(/<form\b/i);
    expect(html).not.toContain(SIG_REG_SIGNUP_AUTOCOMPLETE);
  });

  it("update_required branch: UpdateRequiredGate renders and the registered shell does not mount", async () => {
    const viewer = {
      update_required: true,
      direction: "app",
      server_api_epoch: 2,
    } as unknown as ViewerState;
    const html = await renderApp(viewer);
    expect(html).toContain('data-gate="update-required"');
    expect(html).not.toContain(SIG_REG_EMAIL_FIELD);
  });

  it("GATE ORDER: synthetic ViewerState satisfying BOTH update_required AND registration_required renders the update gate, not the registration form", async () => {
    const synthetic = {
      update_required: true,
      direction: "server",
      server_api_epoch: 0,
      registration_required: true,
      suggested_name: "",
    } as unknown as ViewerState;
    const html = await renderApp(synthetic);
    expect(html).toContain('data-gate="update-required"');
    expect(html).not.toContain(SIG_REG_EMAIL_FIELD);
  });

  it("GATE ORDER: unreachable wins over update_required (connectivity before compatibility)", async () => {
    const synthetic = {
      backend_unreachable: true,
      server_url: "https://down.example.test",
      message: "mixed",
      update_required: true,
      direction: "app",
      server_api_epoch: 2,
    } as unknown as ViewerState;
    const html = await renderApp(synthetic);
    expect(html).toContain(SIG_UNREACHABLE_GATE);
    expect(html).not.toContain('data-gate="update-required"');
    expect(html).not.toMatch(/<input\b/i);
    expect(html).not.toMatch(/<form\b/i);
  });
});

it("opens Login for a returning user even when signup remains available", async () => {
  const { RegistrationGate } = await import("./registration-gate");
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    React.createElement(
      QueryClientProvider,
      { client },
      React.createElement(RegistrationGate, { signupEnabled: true, preferLogin: true }),
    ),
  );
  expect(html).toContain(SIG_REG_LOGIN_AUTOCOMPLETE);
  expect(html).not.toContain(SIG_REG_SIGNUP_AUTOCOMPLETE);
});

it.each([true, false])(
  "server editing follows the product option (enabled=%s) in login and signup",
  async (enabled) => {
    for (const signupEnabled of [true, false]) {
      const html = await renderApp(
        { registration_required: true, suggested_name: "" },
        enabled,
        signupEnabled,
      );
      expect(html.includes('aria-label="Change server"')).toBe(enabled);
      expect(html).toContain('type="email"');
    }
  },
);

it("the app update dialog is reachable from every gate (login, unreachable, update required)", async () => {
  const gates = [
    { registration_required: true, suggested_name: "" },
    { backend_unreachable: true, server_url: "https://down.example.test", message: "down" },
    { update_required: true, direction: "app", server_api_epoch: 2 },
  ] as unknown as ViewerState[];
  for (const viewer of [undefined, ...gates]) {
    expect(await renderApp(viewer)).toContain("data-app-update-dialog");
  }
});
