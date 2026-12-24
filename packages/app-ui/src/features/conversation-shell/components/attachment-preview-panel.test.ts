// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientPlatform } from "@silverhand/client";
import type { AttachmentSnapshot } from "@silverhand/shared";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  compact: true,
  backendRequest: vi.fn(),
  openExternal: vi.fn(async () => {}),
  saveAttachment: vi.fn(async () => ({ ok: true as const })),
  openAttachmentExternal: undefined as ClientPlatform["files"]["openAttachmentExternal"],
  inlineHtmlPreview: false as boolean | undefined,
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
}));

vi.mock("@/navigation/layout", () => ({
  useCompactLayout: () => state.compact,
}));

vi.mock("@/platform", () => {
  const get = (): ClientPlatform =>
    ({
      client: {
        backendRequest: state.backendRequest,
      },
      files: {
        openExternal: state.openExternal,
        saveAttachment: state.saveAttachment,
        ...(state.openAttachmentExternal
          ? { openAttachmentExternal: state.openAttachmentExternal }
          : {}),
        ...(state.inlineHtmlPreview !== undefined
          ? { inlineHtmlPreview: state.inlineHtmlPreview }
          : {}),
      },
    }) as unknown as ClientPlatform;
  return {
    getPlatform: get,
    getOptionalPlatform: get,
  };
});

vi.mock("@/lib/toast", () => {
  const toast = Object.assign(
    (...args: unknown[]) => state.toastInfo(...args),
    {
      error: (...args: unknown[]) => state.toastError(...args),
      success: (...args: unknown[]) => state.toastSuccess(...args),
    },
  );
  return { toast };
});

vi.mock("@/navigation/provider", () => ({
  useNavigationDriver: () => ({
    go: vi.fn(),
    back: vi.fn(),
    selectTab: vi.fn(),
    tab: "chat",
    canBack: true,
    registerLeaveGuard: () => () => {},
  }),
  useNavigationReader: () => () => ({
    driver: { go: vi.fn(), selectTab: vi.fn(), openSection: vi.fn() },
    location: { pathname: "/chat/w/w1/c/c1", search: "" },
  }),
}));

import { __clearAttachmentPreviewMetaForTests } from "@/features/attachments/attachment-preview";
import {
  collapseAttachmentTabToPanel,
  openAttachmentPanelCommand,
} from "@/features/conversation-shell/model/open-attachment-panel";
import {
  __resetAttachmentBlobCacheForTest,
  bumpAttachmentRevision,
} from "@/features/attachments/attachment-blob-cache";
import { ATTACHMENT_PREVIEW_RENDER_BUDGET_BYTES } from "@/features/messages/model/markdown-render-budget";
import { AttachmentTile } from "@/features/messages/components/message-attachments";
import { Markdown } from "@/features/messages/components/markdown";
import { AttachmentSidePanel } from "./attachment-side-panel";

let container: HTMLDivElement;
let root: Root;

function wrap(element: React.ReactElement): React.ReactElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return React.createElement(QueryClientProvider, { client: qc }, element);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function findDownloadButton(host: HTMLElement): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>('button[aria-label*="Download"], button[aria-label*="下载"]');
}

beforeEach(() => {
  state.compact = true;
  state.inlineHtmlPreview = false;
  state.openAttachmentExternal = undefined;
  state.backendRequest.mockReset();
  state.openExternal.mockReset();
  state.saveAttachment.mockReset().mockResolvedValue({ ok: true });
  state.toastError.mockReset();
  state.toastSuccess.mockReset();
  state.toastInfo.mockReset();
  __clearAttachmentPreviewMetaForTests();
  __resetAttachmentBlobCacheForTest();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("AttachmentSidePanel Android compact preview lifecycle (#144)", () => {
  it("falls back to command-recorded MIME metadata for extensionless README + text/markdown when both response headers are missing", async () => {
    const openRoute = vi.fn();
    openAttachmentPanelCommand(
      openRoute,
      {
        id: "att_readme_noext",
        filename: "README",
        content_type: "text/markdown",
      },
      "c1",
    );
    expect(openRoute).toHaveBeenCalledExactlyOnceWith("att_readme_noext", "c1");

    const markdownBytes = bytesOf("# 无后缀 README\n\n正文段落");
    state.backendRequest.mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      bodyBytes: markdownBytes,
    });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_readme_noext",
            onClose: vi.fn(),
            onExpand: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain("README");
    expect(container.querySelector("h1")?.textContent).toBe("无后缀 README");
    expect(container.querySelector("iframe")).toBeNull();
    // Compact mode hides the redundant close (×) button and Expand button.
    expect(container.querySelector("[data-sticker-close]")).toBeNull();

    const dlBtn = findDownloadButton(container);
    expect(dlBtn).not.toBeNull();
    await act(async () => {
      dlBtn!.click();
    });
    await flush();
    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "README",
      bytes: markdownBytes,
    });
  });

  it("falls back to command-recorded filename metadata for 说明.md + text/plain when both response headers are missing", async () => {
    const openRoute = vi.fn();
    openAttachmentPanelCommand(
      openRoute,
      {
        id: "att_md_nohdr",
        filename: "说明.md",
        content_type: "text/plain",
      },
      "c1",
    );
    expect(openRoute).toHaveBeenCalledExactlyOnceWith("att_md_nohdr", "c1");

    const markdownBytes = bytesOf("# 标题测试\n\n- 列表项\n\n```ts\nconst ok = 1;\n```");
    state.backendRequest.mockResolvedValue({
      status: 200,
      statusText: "OK",
      headers: {},
      bodyBytes: markdownBytes,
    });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_md_nohdr",
            onClose: vi.fn(),
            onExpand: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain("说明.md");
    expect(container.querySelector("h1")?.textContent).toBe("标题测试");
    expect(container.querySelector(".code-block")).not.toBeNull();
    expect(container.querySelector("[data-sticker-close]")).toBeNull();

    const dlBtn = findDownloadButton(container);
    expect(dlBtn).not.toBeNull();
    await act(async () => {
      dlBtn!.click();
    });
    await flush();
    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "说明.md",
      bytes: markdownBytes,
    });
  });

  it("preserves metadata through tab-to-panel collapse when response omits both headers", async () => {
    state.compact = false;
    const openRoute = vi.fn();
    const closeTab = vi.fn();
    const activateChat = vi.fn();
    collapseAttachmentTabToPanel(
      {
        attachmentId: "att_from_tab",
        filename: "说明.md",
        contentType: "text/plain",
      },
      closeTab,
      activateChat,
      (attachment) => openAttachmentPanelCommand(openRoute, attachment, "c1"),
    );
    expect(closeTab).toHaveBeenCalledTimes(1);
    expect(activateChat).toHaveBeenCalledTimes(1);
    expect(openRoute).toHaveBeenCalledExactlyOnceWith("att_from_tab", "c1");

    state.backendRequest.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {},
      bodyBytes: bytesOf("# 来自标签页"),
    });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_from_tab",
            onClose: vi.fn(),
            onExpand: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.textContent).toContain("说明.md");
    expect(container.querySelector("h1")?.textContent).toBe("来自标签页");
  });

  it("keeps Close (×) and Expand controls on wide screens", async () => {
    state.compact = false;
    state.inlineHtmlPreview = undefined;
    state.backendRequest.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {
        "content-type": "text/markdown",
        "content-disposition": 'attachment; filename="wide.md"',
      },
      bodyBytes: bytesOf("# Wide"),
    });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_wide",
            onClose: vi.fn(),
            onExpand: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.querySelector("[data-sticker-close]")).not.toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("Wide");
  });

  it("never mounts an iframe on Android when a Markdown-labelled attachment returns text/html (direct and after revision), and download returns original bytes", async () => {
    const htmlPayload = "<h1>Not Markdown</h1><script>window.__evil=1</script>";
    openAttachmentPanelCommand(
      vi.fn(),
      {
        id: "att_conflict",
        filename: "README.md",
        content_type: "text/markdown",
      },
      "c1",
    );
    // First load: legitimate Markdown
    state.backendRequest.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {
        "content-type": "text/markdown",
        "content-disposition": 'attachment; filename="README.md"',
      },
      bodyBytes: bytesOf("# Safe Initial"),
    });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_conflict",
            onClose: vi.fn(),
          }),
        ),
      );
    });
    await flush();
    expect(container.querySelector("h1")?.textContent).toBe("Safe Initial");
    expect(container.querySelector("iframe")).toBeNull();

    // Revision changes Content-Type to text/html
    state.backendRequest.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-disposition": 'attachment; filename="README.md"',
      },
      bodyBytes: bytesOf(htmlPayload),
    });
    await act(async () => {
      bumpAttachmentRevision("att_conflict", 2);
    });
    await flush();

    expect(container.querySelector("iframe")).toBeNull();
    expect(container.querySelector(".markdown-body")).toBeNull();

    // Clicking Download fetches original bytes with attachment ID & filename.
    state.backendRequest.mockResolvedValueOnce({
      status: 200,
      statusText: "OK",
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-disposition": 'attachment; filename="README.md"',
      },
      bodyBytes: bytesOf(htmlPayload),
    });
    const dl = findDownloadButton(container);
    expect(dl).not.toBeNull();
    await act(async () => {
      dl!.click();
    });
    await flush();

    expect(state.backendRequest).toHaveBeenLastCalledWith({
      path: "/api/attachments/att_conflict",
      responseType: "arrayBuffer",
    });
    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "README.md",
      bytes: bytesOf(htmlPayload),
    });
  });

  it("allows cold-start ID-only download with a safe fallback filename when response has no headers", async () => {
    const raw = bytesOf("binary-or-unknown-content");
    state.backendRequest
      .mockResolvedValueOnce({ status: 200, statusText: "OK", headers: {}, bodyBytes: raw })
      .mockResolvedValueOnce({ status: 200, statusText: "OK", headers: {}, bodyBytes: raw });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_cold_id",
            onClose: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.querySelector("iframe")).toBeNull();
    const dl = findDownloadButton(container);
    expect(dl).not.toBeNull();
    await act(async () => {
      dl!.click();
    });
    await flush();

    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "attachment-att_cold_id",
      bytes: raw,
    });
  });

  it("supports download retry after initial preview error, and reports error without saving an empty file when offline/forbidden", async () => {
    const original = bytesOf("# Recovered Doc");
    // 1. Preview fails, download retry succeeds with Content-Disposition filename
    state.backendRequest
      .mockResolvedValueOnce({ status: 503, statusText: "Unavailable", headers: {}, bodyText: "{}" })
      .mockResolvedValueOnce({
        status: 200,
        statusText: "OK",
        headers: {
          "content-type": "text/markdown",
          "content-disposition": `attachment; filename="ascii.md"; filename*=UTF-8''%E6%81%A2%E5%A4%8D.md`,
        },
        bodyBytes: original,
      });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_err_retry",
            onClose: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    const dl1 = findDownloadButton(container);
    expect(dl1).not.toBeNull();
    await act(async () => {
      dl1!.click();
    });
    await flush();

    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "恢复.md",
      bytes: original,
    });

    // 2. Sustained forbidden (403): download fails with explicit error toast and never saves
    state.saveAttachment.mockClear();
    state.toastError.mockClear();
    state.backendRequest.mockResolvedValueOnce({
      status: 403,
      statusText: "Forbidden",
      headers: {},
      bodyText: JSON.stringify({ error: "Access denied" }),
    });

    await act(async () => {
      dl1!.click();
    });
    await flush();

    expect(state.saveAttachment).not.toHaveBeenCalled();
    expect(state.toastError).toHaveBeenCalledTimes(1);
  });

  it("degrades >512 KiB Chinese UTF-8 Markdown while keeping Download saving the full original bytes", async () => {
    const body = "汉".repeat(Math.ceil((ATTACHMENT_PREVIEW_RENDER_BUDGET_BYTES + 30) / 3));
    const fullBytes = bytesOf(body);
    expect(fullBytes.byteLength).toBeGreaterThan(ATTACHMENT_PREVIEW_RENDER_BUDGET_BYTES);
    state.backendRequest
      .mockResolvedValueOnce({
        status: 200,
        statusText: "OK",
        headers: {
          "content-type": "text/markdown",
          "content-disposition": 'attachment; filename="large-cn.md"',
        },
        bodyBytes: fullBytes,
      })
      .mockResolvedValueOnce({
        status: 200,
        statusText: "OK",
        headers: {
          "content-type": "text/markdown",
          "content-disposition": 'attachment; filename="large-cn.md"',
        },
        bodyBytes: fullBytes,
      });

    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentSidePanel, {
            attachmentId: "att_large_cn",
            onClose: vi.fn(),
          }),
        ),
      );
    });
    await flush();

    expect(container.querySelector("pre")).not.toBeNull();
    const dl = findDownloadButton(container);
    expect(dl).not.toBeNull();
    await act(async () => {
      dl!.click();
    });
    await flush();

    expect(state.saveAttachment).toHaveBeenCalledWith({
      filename: "large-cn.md",
      bytes: fullBytes,
    });
  });
});

describe("AttachmentTile entry gating on Android vs Desktop (#144)", () => {
  async function renderTile(att: AttachmentSnapshot, onOpen = vi.fn()) {
    await act(async () => {
      root.render(
        wrap(
          React.createElement(AttachmentTile, {
            attachment: att,
            onOpenAttachment: onOpen,
          }),
        ),
      );
    });
    const buttons = container.querySelectorAll<HTMLButtonElement>("button");
    return { mainButton: buttons[0]!, downloadButton: buttons[buttons.length - 1]!, onOpen };
  }

  it("enables .md with text/plain on Android while keeping README.md+text/html, trick.html+text/plain, foo.md.exe, and octet-stream+.html download-only", async () => {
    state.inlineHtmlPreview = false;
    state.openAttachmentExternal = undefined;

    const md = await renderTile({
      id: "a1",
      filename: "说明.MD",
      content_type: "text/plain; charset=utf-8",
      size: 120,
    });
    expect(md.mainButton.disabled).toBe(false);
    await act(async () => {
      md.mainButton.click();
    });
    expect(md.onOpen).toHaveBeenCalledTimes(1);

    for (const blocked of [
      { id: "a2", filename: "README.md", content_type: "text/html", size: 80 },
      { id: "a3", filename: "trick.html", content_type: "text/plain", size: 80 },
      { id: "a4", filename: "foo.md.exe", content_type: "application/octet-stream", size: 80 },
      { id: "a5", filename: "page.html", content_type: "application/octet-stream", size: 80 },
    ]) {
      const tile = await renderTile(blocked);
      expect(tile.mainButton.disabled, blocked.filename).toBe(true);
      expect(tile.downloadButton.disabled, blocked.filename).toBe(false);
    }
  });

  it("preserves Desktop/Web preview for octet-stream + .html", async () => {
    state.compact = false;
    state.inlineHtmlPreview = undefined;
    const tile = await renderTile({
      id: "a_desk",
      filename: "page.html",
      content_type: "application/octet-stream",
      size: 80,
    });
    expect(tile.mainButton.disabled).toBe(false);
    await act(async () => {
      tile.mainButton.click();
    });
    expect(tile.onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("Markdown link clicks in DOM (#144)", () => {
  it("does not call openExternal for relative paths, anchors, or protocol-relative URLs, while opening valid http/https/mailto links", async () => {
    await act(async () => {
      root.render(
        wrap(
          React.createElement(Markdown, {
            content:
              "[Rel](./guide.md) [Anchor](#sec) [Proto](//evil.example/x) [Web](https://example.com/ok) [Mail](mailto:hi@example.com)",
          }),
        ),
      );
    });

    for (const inert of container.querySelectorAll<HTMLElement>('[data-markdown-link="inert"]')) {
      await act(async () => {
        inert.click();
      });
    }
    expect(state.openExternal).not.toHaveBeenCalled();

    const links = container.querySelectorAll<HTMLAnchorElement>("a[href]");
    expect(links.length).toBe(2);
    await act(async () => {
      links[0]!.click();
      links[1]!.click();
    });
    expect(state.openExternal).toHaveBeenNthCalledWith(1, "https://example.com/ok");
    expect(state.openExternal).toHaveBeenNthCalledWith(2, "mailto:hi@example.com");
  });
});
