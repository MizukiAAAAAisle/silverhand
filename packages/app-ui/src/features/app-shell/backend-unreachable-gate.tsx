import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Brandmark } from "@/components/brand/brandmark";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  ChevronRightIcon,
  GridLoaderIcon,
  OfflineIcon,
  RetryIcon,
  ServerIcon,
  ShieldCheckIcon,
  SpinnerIcon,
} from "@/icons";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useServerEnvironment } from "@/features/session/server-environment";
import { AuthSplitLayout } from "./auth-split-layout";
import { checkAndSaveServerAddress } from "./server-address-control";

/** Brand-only hold before showing the quiet connecting caption (0–2s). */
export const SESSION_CONNECTING_HINT_MS = 2_000;

/** Fallback hold before transitioning an unanswered startup probe to the offline gate (8s). */
export const SESSION_CONNECTING_TIMEOUT_MS = 8_000;

export type SessionConnectPhase = "brand" | "connecting" | "timed_out";

/**
 * Tracks startup session-probe progress so cold launches avoid both a bare
 * blank canvas and an endless spinner:
 *   - 0–2s: Brandmark + GridLoaderIcon (no flashing caption on fast starts)
 *   - 2–8s: adds the quiet "Connecting to server…" caption
 *   - ≥8s:  surfaces `BackendUnreachableGate` without clearing any session
 */
export function useSessionConnectPhase(pending: boolean): SessionConnectPhase {
  const [phase, setPhase] = useState<SessionConnectPhase>("brand");

  useEffect(() => {
    if (!pending) {
      setPhase("brand");
      return;
    }
    setPhase("brand");
    const hintTimer = window.setTimeout(() => {
      setPhase((current) => (current === "brand" ? "connecting" : current));
    }, SESSION_CONNECTING_HINT_MS);
    const timeoutTimer = window.setTimeout(() => {
      setPhase("timed_out");
    }, SESSION_CONNECTING_TIMEOUT_MS);
    return () => {
      window.clearTimeout(hintTimer);
      window.clearTimeout(timeoutTimer);
    };
  }, [pending]);

  return pending ? phase : "brand";
}

export function SessionConnectingSkeleton({
  showHint = false,
}: {
  showHint?: boolean;
}): JSX.Element {
  return (
    <main
      data-gate="connecting"
      role="status"
      aria-live="polite"
      aria-busy="true"
      className="grid h-screen w-screen place-items-center bg-bg-base px-7 text-text-primary"
    >
      <div className="flex -translate-y-5 flex-col items-center gap-6">
        <Brandmark className="h-[46px] w-[46px] shrink-0 text-text-primary opacity-92" />
        <div className="flex flex-col items-center gap-2.5">
          <GridLoaderIcon className="h-[18px] w-[18px] text-text-muted" aria-hidden="true" />
          {showHint ? (
            <p
              data-connecting-hint
              className="offline-gate-fade m-0 text-[12.5px] tracking-[0.01em] text-text-muted"
            >
              {t("appShell.unreachable.connecting")}
            </p>
          ) : (
            <span className="sr-only">{t("appShell.unreachable.connecting")}</span>
          )}
        </div>
      </div>
    </main>
  );
}

export interface BackendUnreachableGateProps {
  serverUrl?: string;
  message?: string;
  retrying?: boolean;
  showServerAddress?: boolean;
  onRetry: () => void;
}

function formatServerHost(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

/** Detects a fresh install / cleared profile that has no server address configured yet. */
export function isUnconfiguredServerMessage(serverUrl: string, rawMessage: string): boolean {
  return serverUrl.trim() === "" || /select a server first/i.test(rawMessage);
}

/**
 * Full-screen offline / unreachable gate (Proposal A — Editorial Quiet Canvas).
 *
 * Distinguishes two distinct states:
 *   1. Unconfigured (`!serverUrl` / "Select a server first."): guides the user
 *      directly to configure their server address without blaming the network.
 *   2. Configured but unreachable: calm ink status chip + reassurance that the
 *      user's session & chats are intact + primary Retry + secondary Change server.
 *
 * Technical details default to expanded so engineers can read the raw error
 * directly without an extra click, and remain collapsible.
 * The inline server-address editor mounts ONLY after the user explicitly opens
 * it, keeping the default DOM strictly free of `<input>` and `<form>`.
 */
export function BackendUnreachableGate({
  serverUrl,
  message,
  retrying = false,
  showServerAddress = true,
  onRetry,
}: BackendUnreachableGateProps): JSX.Element {
  const qc = useQueryClient();
  const environment = useServerEnvironment();
  const resolvedUrl = (serverUrl || environment.data?.url || "").trim();
  const rawMessage = (message || t("appShell.unreachable.timeoutDetail")).replace(/^Error:\s*/, "");
  const unconfigured = isUnconfiguredServerMessage(resolvedUrl, rawMessage);
  const hostLabel = resolvedUrl ? formatServerHost(resolvedUrl) : t("appShell.server.notSet");
  const stateCode = unconfigured ? "SERVER_NOT_CONFIGURED" : "BACKEND_UNREACHABLE";

  const [detailsOpen, setDetailsOpen] = useState(true);
  const [editingServer, setEditingServer] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<{ title: string; detail: string | null } | null>(null);
  const changeServerRef = useRef<HTMLButtonElement | null>(null);

  const openEditor = () => {
    setDraft(resolvedUrl);
    setSaveError(null);
    setEditingServer(true);
  };

  const closeEditor = (restoreFocus: boolean) => {
    setEditingServer(false);
    setSaveError(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        changeServerRef.current?.focus();
      });
    }
  };

  const submitServerAddress = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || retrying) return;
    setSaving(true);
    setSaveError(null);
    const failure = await checkAndSaveServerAddress(qc, draft);
    setSaving(false);
    if (failure) {
      setSaveError(failure);
      return;
    }
    closeEditor(false);
    onRetry();
  };

  return (
    <AuthSplitLayout quiet>
      <section
        data-gate="backend-unreachable"
        data-offline-mode={unconfigured ? "unconfigured" : "unreachable"}
        aria-labelledby="offline-gate-title"
        className="offline-gate-fade flex w-full max-w-90 flex-col"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <div className="mb-4.5">
          <span
            data-offline-host-chip
            title={resolvedUrl || undefined}
            className="inline-flex max-w-full items-center gap-1.5 rounded-(--chip-radius) bg-(--chip-bg) px-2.5 py-1.25 text-xs font-medium text-text-secondary"
          >
            {unconfigured ? (
              <ServerIcon className="size-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <OfflineIcon className="size-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate font-mono text-[11.5px]">{hostLabel}</span>
          </span>
        </div>

        <h1
          id="offline-gate-title"
          className="mb-3 font-serif text-[26px] font-semibold leading-[1.22] tracking-[-0.025em] text-text-primary"
        >
          {unconfigured
            ? t("appShell.unreachable.unconfiguredTitle")
            : t("appShell.unreachable.title")}
        </h1>

        <p
          className={cn(
            "text-[14.5px] leading-relaxed text-text-secondary",
            unconfigured ? "mb-7" : "mb-4.5",
          )}
        >
          {unconfigured
            ? t("appShell.unreachable.unconfiguredDescription")
            : t("appShell.unreachable.description")}
        </p>

        {unconfigured ? null : (
          <div
            role="note"
            data-offline-reassurance
            className="mb-7 flex items-start gap-2.5 rounded-(--card-radius) border border-border-subtle bg-bg-primary px-3.25 py-2.75 text-[13px] leading-relaxed text-text-secondary"
          >
            <ShieldCheckIcon
              className="mt-0.5 size-4 shrink-0 text-text-primary opacity-75"
              aria-hidden="true"
            />
            <span className="text-pretty">{t("appShell.unreachable.reassurance")}</span>
          </div>
        )}

        {editingServer ? (
          <form
            data-offline-server-editor
            onSubmit={(event) => void submitServerAddress(event)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                closeEditor(true);
              }
            }}
            className="flex flex-col gap-2.5 rounded-(--card-radius) border border-border bg-bg-primary p-3"
          >
            <Label htmlFor="offline-server-address">{t("appShell.server.address")}</Label>
            <Input
              id="offline-server-address"
              type="url"
              autoFocus
              value={draft}
              disabled={saving || retrying}
              placeholder="https://silverhand.example.com"
              aria-invalid={saveError ? true : undefined}
              className={cn(
                "font-mono text-sm",
                saveError && "border-error focus-visible:border-error",
              )}
              onChange={(event) => setDraft(event.target.value)}
            />
            {saveError ? (
              <div role="alert" className="flex flex-col gap-0.5 text-xs">
                <p className="text-error">{saveError.title}</p>
                {saveError.detail ? (
                  <p className="wrap-break-word text-text-muted">{saveError.detail}</p>
                ) : null}
              </div>
            ) : null}
            <div className="mt-0.5 grid grid-cols-2 gap-2">
              <Button
                type="submit"
                variant="primary"
                size="md"
                className="h-10 w-full justify-center"
                disabled={saving || retrying || draft.trim() === ""}
              >
                {saving ? (
                  <SpinnerIcon
                    className="size-3.5 animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {saving ? t("common.checking") : t("appShell.unreachable.saveAndRetry")}
              </Button>
              <Button
                type="button"
                variant="cancel"
                size="md"
                data-offline-secondary-action
                className="h-10 w-full justify-center"
                disabled={saving}
                onClick={() => closeEditor(true)}
              >
                {t("common.cancel")}
              </Button>
            </div>
          </form>
        ) : unconfigured ? (
          <div className="flex flex-col gap-2.5">
            {showServerAddress ? (
              <Button
                ref={changeServerRef}
                type="button"
                variant="primary"
                size="lg"
                data-offline-configure-server
                aria-label={t("appShell.server.change")}
                className="h-12 w-full justify-center text-[15px] font-semibold"
                disabled={retrying}
                onClick={openEditor}
              >
                <span>{t("appShell.unreachable.setServer")}</span>
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <Button
              type="button"
              variant="primary"
              size="lg"
              data-offline-retry
              className="h-12 w-full justify-center text-[15px] font-semibold"
              disabled={retrying}
              aria-busy={retrying || undefined}
              onClick={onRetry}
            >
              {retrying ? (
                <SpinnerIcon
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
              ) : (
                <RetryIcon className="size-4 shrink-0" aria-hidden="true" />
              )}
              <span>
                {retrying ? t("appShell.unreachable.retrying") : t("appShell.unreachable.retry")}
              </span>
            </Button>

            {showServerAddress ? (
              <Button
                ref={changeServerRef}
                type="button"
                variant="cancel"
                size="lg"
                data-offline-secondary-action
                aria-label={t("appShell.server.change")}
                className="h-[46px] w-full justify-center text-sm font-medium"
                disabled={retrying}
                onClick={openEditor}
              >
                <span>{t("appShell.unreachable.changeServer")}</span>
              </Button>
            ) : null}
          </div>
        )}

        <footer className="mt-auto border-t border-border-subtle pt-7">
          <button
            type="button"
            data-offline-details-toggle
            aria-expanded={detailsOpen}
            aria-controls="offline-technical-details"
            className="inline-flex min-h-9 items-center gap-1.5 text-xs text-text-muted hover:text-text-secondary focus-outline"
            onClick={() => setDetailsOpen((open) => !open)}
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
                detailsOpen && "rotate-90",
              )}
              aria-hidden="true"
            />
            <span>{t("appShell.unreachable.details")}</span>
          </button>

          {detailsOpen ? (
            <div
              id="offline-technical-details"
              className="mt-2 rounded-(--card-radius) bg-(--chip-bg) px-3 py-2.5 text-[11.5px] leading-relaxed"
            >
              <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                <dt className="text-text-muted">{t("appShell.unreachable.stateLabel")}</dt>
                <dd className="m-0 break-all font-mono text-text-secondary">{stateCode}</dd>
                {resolvedUrl ? (
                  <>
                    <dt className="text-text-muted">{t("appShell.unreachable.originLabel")}</dt>
                    <dd className="m-0 break-all font-mono text-text-secondary">{resolvedUrl}</dd>
                  </>
                ) : null}
                <dt className="text-text-muted">{t("appShell.unreachable.rawDetailLabel")}</dt>
                <dd className="m-0 break-all font-mono text-text-secondary">{rawMessage}</dd>
              </dl>
            </div>
          ) : null}
        </footer>
      </section>
    </AuthSplitLayout>
  );
}
