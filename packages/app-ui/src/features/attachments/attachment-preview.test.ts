import { beforeEach, describe, expect, it } from "vitest";
import {
  __clearAttachmentPreviewMetaForTests,
  attachmentPreviewKind,
  canPreviewAttachmentKind,
  fallbackAttachmentFilename,
  getAttachmentPreviewMeta,
  rememberAttachmentPreviewMeta,
  resolvePreviewContentType,
  supportedAttachmentPreviewKind,
} from "./attachment-preview";

describe("attachmentPreviewKind", () => {
  it("classifies an explicit text/markdown or text/x-markdown type", () => {
    expect(attachmentPreviewKind("text/markdown", "notes.md")).toBe("markdown");
    expect(attachmentPreviewKind("text/x-markdown", "notes.md")).toBe("markdown");
    expect(attachmentPreviewKind("text/x-markdown; charset=utf-8", "notes")).toBe("markdown");
  });

  it("classifies an explicit text/html type", () => {
    expect(attachmentPreviewKind("text/html", "mockup.html")).toBe("html");
  });

  it("drops a charset parameter before matching", () => {
    expect(attachmentPreviewKind("text/html; charset=utf-8", "a.html")).toBe("html");
  });

  it("falls back to the filename suffix for a legacy octet-stream row", () => {
    // Old rows persist application/octet-stream even for .md/.html — a
    // content-type-only check would miss every one of them.
    expect(attachmentPreviewKind("application/octet-stream", "readme.md")).toBe("markdown");
    expect(attachmentPreviewKind("application/octet-stream", "page.html")).toBe("html");
    expect(attachmentPreviewKind("application/octet-stream", "page.htm")).toBe("html");
    expect(attachmentPreviewKind("application/octet-stream", "doc.markdown")).toBe("markdown");
  });

  it("falls back to the suffix when the type is empty", () => {
    expect(attachmentPreviewKind("", "notes.md")).toBe("markdown");
  });

  it("allows text/plain fallback for .md/.markdown only, including uppercase CJK names", () => {
    expect(attachmentPreviewKind("text/plain; charset=utf-8", "说明.MD")).toBe("markdown");
    expect(attachmentPreviewKind("text/plain", "guide.markdown")).toBe("markdown");
    expect(attachmentPreviewKind("text/plain", "notes.txt")).toBeNull();
    expect(attachmentPreviewKind("text/plain", "foo.md.exe")).toBeNull();
  });

  it("never upgrades text/plain + .html to html", () => {
    // A file explicitly served as text/plain must NOT be sandbox-rendered as
    // HTML just because it is named .html.
    expect(attachmentPreviewKind("text/plain", "trick.html")).toBeNull();
    expect(attachmentPreviewKind("text/plain", "trick.htm")).toBeNull();
  });

  it("lets explicit text/html win over a conflicting .md filename", () => {
    expect(attachmentPreviewKind("text/html", "README.md")).toBe("html");
    expect(attachmentPreviewKind("text/html; charset=utf-8", "README.md")).toBe("html");
  });

  it("is null for a non-previewable type or double-extension executable", () => {
    expect(attachmentPreviewKind("image/png", "shot.png")).toBeNull();
    expect(attachmentPreviewKind("application/pdf", "doc.pdf")).toBeNull();
    expect(attachmentPreviewKind("application/octet-stream", "foo.md.exe")).toBeNull();
  });

  it("is null for a generic type with an unknown suffix", () => {
    expect(attachmentPreviewKind("application/octet-stream", "archive.bin")).toBeNull();
  });
});

describe("platform capability gating for inline HTML previews", () => {
  const androidFiles = { inlineHtmlPreview: false };
  const desktopFiles = {};

  it("blocks html (including README.md + text/html and octet-stream + .html) on Android while keeping markdown", () => {
    expect(canPreviewAttachmentKind("markdown", androidFiles)).toBe(true);
    expect(canPreviewAttachmentKind("html", androidFiles)).toBe(false);
    expect(supportedAttachmentPreviewKind("text/markdown", "notes.md", androidFiles)).toBe(
      "markdown",
    );
    expect(
      supportedAttachmentPreviewKind("text/plain; charset=utf-8", "说明.MD", androidFiles),
    ).toBe("markdown");
    expect(supportedAttachmentPreviewKind("text/html", "README.md", androidFiles)).toBeNull();
    expect(supportedAttachmentPreviewKind("text/html", "mockup.html", androidFiles)).toBeNull();
    expect(
      supportedAttachmentPreviewKind("application/octet-stream", "page.html", androidFiles),
    ).toBeNull();
    expect(
      supportedAttachmentPreviewKind("application/octet-stream", "page.htm", androidFiles),
    ).toBeNull();
  });

  it("preserves desktop/web inline HTML preview for explicit text/html and legacy octet-stream .html/.htm", () => {
    expect(canPreviewAttachmentKind("html", desktopFiles)).toBe(true);
    expect(supportedAttachmentPreviewKind("text/html", "mockup.html", desktopFiles)).toBe("html");
    expect(supportedAttachmentPreviewKind("text/html", "README.md", desktopFiles)).toBe("html");
    expect(
      supportedAttachmentPreviewKind("application/octet-stream", "page.html", desktopFiles),
    ).toBe("html");
    expect(
      supportedAttachmentPreviewKind("application/octet-stream", "page.htm", desktopFiles),
    ).toBe("html");
  });
});

describe("resolvePreviewContentType", () => {
  it("falls back to entry metadata when the response omitted Content-Type (defaulted to octet-stream) and Content-Disposition", () => {
    expect(resolvePreviewContentType("application/octet-stream", "text/markdown", null)).toBe(
      "text/markdown",
    );
    expect(resolvePreviewContentType("", "text/plain", null)).toBe("text/plain");
  });

  it("always lets an explicit response Content-Type override stale entry metadata", () => {
    expect(resolvePreviewContentType("text/html", "text/markdown", "README.md")).toBe("text/html");
    expect(resolvePreviewContentType("application/pdf", "text/markdown", "doc.pdf")).toBe(
      "application/pdf",
    );
  });

  it("uses the response filename suffix over stale fallback metadata when fetched type is generic", () => {
    expect(resolvePreviewContentType("application/octet-stream", "text/markdown", "page.html")).toBe(
      "text/html",
    );
    expect(
      resolvePreviewContentType("application/octet-stream", "text/markdown", "payload.exe"),
    ).toBe("application/octet-stream");
    expect(resolvePreviewContentType("application/octet-stream", "text/markdown", "notes")).toBe(
      "text/markdown",
    );
  });
});

describe("attachment preview metadata cache and fallback filenames", () => {
  beforeEach(() => {
    __clearAttachmentPreviewMetaForTests();
  });

  it("remembers and retrieves attachment metadata by id", () => {
    rememberAttachmentPreviewMeta({
      id: "att_1",
      filename: "说明.MD",
      content_type: "text/plain; charset=utf-8",
    });
    expect(getAttachmentPreviewMeta("att_1")).toEqual({
      filename: "说明.MD",
      contentType: "text/plain; charset=utf-8",
    });
    expect(getAttachmentPreviewMeta("missing")).toBeNull();
  });

  it("builds a safe fallback filename from the attachment id", () => {
    expect(fallbackAttachmentFilename("att_99")).toBe("attachment-att_99");
    expect(fallbackAttachmentFilename("..//bad id!")).toBe("attachment-.._bad_id");
    expect(fallbackAttachmentFilename("///")).toBe("attachment");
  });
});
