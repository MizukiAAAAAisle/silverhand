import type { FileCapability } from "@silverhand/client";
import {
  effectiveAttachmentMime,
  extOfFilename,
  isGenericMimeHint,
  mimeFromFilename,
  type AttachmentSnapshot,
} from "@silverhand/shared";
import { getOptionalPlatform } from "@/platform";

export type AttachmentPreviewKind = "markdown" | "html";

export interface AttachmentPreviewMeta {
  filename: string;
  contentType: string;
}

const MAX_CACHED_META = 200;
const previewMetaCache = new Map<string, AttachmentPreviewMeta>();

/** Remember list/message attachment metadata so a route-driven detail panel
 *  (`?pane=files.<id>`) can still classify and name the attachment when the
 *  bytes response omits `Content-Type` or `Content-Disposition`. */
export function rememberAttachmentPreviewMeta(
  attachment: Pick<AttachmentSnapshot, "id" | "filename" | "content_type">,
): void {
  if (!attachment.id) return;
  if (previewMetaCache.has(attachment.id)) {
    previewMetaCache.delete(attachment.id);
  }
  previewMetaCache.set(attachment.id, {
    filename: attachment.filename ?? "",
    contentType: attachment.content_type ?? "",
  });
  if (previewMetaCache.size > MAX_CACHED_META) {
    const oldest = previewMetaCache.keys().next().value;
    if (oldest !== undefined) previewMetaCache.delete(oldest);
  }
}

export function getAttachmentPreviewMeta(attachmentId: string): AttachmentPreviewMeta | null {
  return previewMetaCache.get(attachmentId) ?? null;
}

export function __clearAttachmentPreviewMetaForTests(): void {
  previewMetaCache.clear();
}

/** Safe fallback filename when neither list metadata nor response headers carry
 *  a filename (e.g. cold-start preview on an ID-only route). */
export function fallbackAttachmentFilename(attachmentId: string): string {
  const safe = attachmentId.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return safe ? `attachment-${safe}` : "attachment";
}

function isMarkdownExtension(filename: string): boolean {
  const ext = extOfFilename(filename);
  return ext === "md" || ext === "markdown";
}

/**
 * The previewer kind for an attachment, or `null` when it has no in-app
 * previewer. Never throws — an empty or malformed content type degrades to the
 * filename suffix, and an unknown suffix degrades to `null`.
 *
 * Markdown and HTML rules are deliberately separated:
 * - Explicit `text/markdown` and `text/x-markdown` classify as `"markdown"`.
 * - Explicit `text/html` classifies as `"html"` even if the filename ends in
 *   `.md` (never downgrade/reclassify explicit HTML as Markdown).
 * - `text/plain` only falls back to `"markdown"` for `.md` / `.markdown`
 *   filenames (common from mobile file pickers and browsers); it NEVER
 *   upgrades `.html`/`.htm` to `"html"`.
 * - Generic/missing MIME hints (`""`, `application/octet-stream`,
 *   `binary/octet-stream`) fall back to `effectiveAttachmentMime`, keeping
 *   legacy `.md`/`.markdown` and `.html`/`.htm` classification intact.
 */
export function attachmentPreviewKind(
  contentType: string,
  filename: string,
): AttachmentPreviewKind | null {
  const base = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  if (base === "text/markdown" || base === "text/x-markdown") return "markdown";
  if (base === "text/html") return "html";
  if (base === "text/plain") {
    return isMarkdownExtension(filename) ? "markdown" : null;
  }
  const mime = effectiveAttachmentMime(contentType, filename);
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/html") return "html";
  return null;
}

/**
 * Whether the current host supports rendering `kind` inside the web previewer.
 * Markdown renders as sanitized React DOM everywhere; inline HTML requires an
 * iframe host (`inlineHtmlPreview !== false`). Android sets
 * `inlineHtmlPreview: false` because its WebView CSP enforces `frame-src 'none'`.
 */
export function canPreviewAttachmentKind(
  kind: AttachmentPreviewKind | null,
  files?: Pick<FileCapability, "inlineHtmlPreview">,
): boolean {
  if (kind === "markdown") return true;
  if (kind === "html") {
    const capability = files ?? getOptionalPlatform()?.files;
    return capability?.inlineHtmlPreview !== false;
  }
  return false;
}

/** Platform-gated preview kind: classifies the attachment and filters out kinds
 *  the active host cannot render in-app. */
export function supportedAttachmentPreviewKind(
  contentType: string,
  filename: string,
  files?: Pick<FileCapability, "inlineHtmlPreview">,
): AttachmentPreviewKind | null {
  const kind = attachmentPreviewKind(contentType, filename);
  return canPreviewAttachmentKind(kind, files) ? kind : null;
}

/**
 * Resolve the effective `contentType` for a fetched attachment preview:
 * - Any explicit (non-generic) `fetchedType` from the HTTP response ALWAYS wins
 *   so a response or revision that turns out to be `text/html` or `application/pdf`
 *   is never masked by stale entry metadata.
 * - When the response omitted `Content-Type` (which `fetchBackendBytes` defaults
 *   to `application/octet-stream`) or sent a generic hint, prefer a suffix-derived
 *   type from `fetchedFilename` when present, otherwise fall back to non-generic
 *   `fallbackType` from entry metadata.
 */
export function resolvePreviewContentType(
  fetchedType: string,
  fallbackType: string,
  fetchedFilename?: string | null,
): string {
  if (!isGenericMimeHint(fetchedType)) return fetchedType;
  if (fetchedFilename) {
    const fromFetchedName = mimeFromFilename(fetchedFilename);
    if (fromFetchedName) return fromFetchedName;
    if (extOfFilename(fetchedFilename)) return fetchedType;
  }
  return !isGenericMimeHint(fallbackType) ? fallbackType : fetchedType;
}
