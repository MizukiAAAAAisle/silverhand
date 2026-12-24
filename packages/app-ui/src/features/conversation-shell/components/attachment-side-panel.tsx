import type { AttachmentSnapshot } from "@silverhand/shared";
import { paneChrome } from "@/components/layout/pane-chrome";
import { SidePanelHeader, SidePanelHeaderTitle } from "@/components/layout/side-panel-header";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { useCompactLayout } from "@/navigation/layout";
import { getPlatform } from "@/platform";
import { DocumentIcon, DownloadIcon, OpenExternalIcon, ExpandIcon } from "@/icons";
import { t } from "@/lib/i18n";
import {
  getAttachmentPreviewMeta,
  resolvePreviewContentType,
} from "@/features/attachments/attachment-preview";
import { openAttachmentExternally } from "@/features/messages/model/open-attachment";
import { saveAttachmentToDisk } from "@/features/messages/model/save-attachment";
import {
  AttachmentDownloadGlyph,
  AttachmentTaskGlyph,
} from "@/features/messages/components/attachment-task-glyph";
import { AttachmentPreviewBody, useAttachmentPreview } from "./channel-view/channel-attachment-tab";

const ACTION_CLASS =
  "flex size-7 shrink-0 items-center justify-center rounded-(--control-radius) text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary focus-outline";

/**
 * A md/html attachment previewed in the right pane, beside the conversation.
 * The route carries only the id, so name and type come from the fetched bytes
 * with fallback to the entry metadata remembered when the preview was opened.
 * Expand hands the preview to the main pane's tab and is withheld on compact,
 * where this panel is already a full page (and Back replaces Close).
 */
export function AttachmentSidePanel({
  attachmentId,
  onClose,
  onBack,
  onExpand,
}: {
  attachmentId: string;
  onClose: () => void;
  /** Returns to the list this preview was opened from. */
  onBack?: () => void;
  onExpand?: (attachment: AttachmentSnapshot) => void;
}): JSX.Element {
  const compact = useCompactLayout();
  const cachedMeta = getAttachmentPreviewMeta(attachmentId);
  const fallbackContentType = cachedMeta?.contentType ?? "";
  const fallbackFilename = cachedMeta?.filename ?? "";
  const { state, readyKind, htmlZoom, onPinch } = useAttachmentPreview(
    attachmentId,
    fallbackContentType,
    fallbackFilename,
  );

  const ready = state.status === "ready" ? state : null;
  const filename = ready?.filename || fallbackFilename;
  const effectiveContentType = ready
    ? resolvePreviewContentType(ready.contentType, fallbackContentType, ready.filename)
    : fallbackContentType;
  const snapshot: AttachmentSnapshot | null = ready
    ? { id: attachmentId, filename, size: ready.size, content_type: effectiveContentType }
    : null;
  const expand =
    !compact && onExpand && snapshot && readyKind !== null ? () => onExpand(snapshot) : null;
  const canOpenExternal = Boolean(getPlatform().files.openAttachmentExternal);
  // Keep Download reachable on error, oversized, and unsupported states so a
  // failed or unpreviewable attachment can always fall back to saving the file.
  const canDownload = state.status !== "loading";
  const openExternal = () => void openAttachmentExternally({ id: attachmentId, filename });
  const download = () => void saveAttachmentToDisk({ id: attachmentId, filename });

  return (
    <aside
      data-panel="side"
      data-pane="attachment"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={paneChrome}
    >
      <SidePanelHeader
        onClose={compact ? undefined : onClose}
        onBack={onBack}
        nativeIdentity={{ kind: "glyph", icon: iconMarkup(DocumentIcon) }}
        nativeFloating={false}
        nativeBar={{
          title: filename,
          titleAction: null,
          actions: canDownload
            ? [
                [
                  ...(ready && canOpenExternal
                    ? [
                        {
                          id: "open",
                          label: t("conversationShell.openInDefaultApp"),
                          icon: iconMarkup(OpenExternalIcon),
                        },
                      ]
                    : []),
                  {
                    id: "download",
                    label: t("conversationShell.download"),
                    icon: iconMarkup(DownloadIcon),
                  },
                ],
              ]
            : [],
          tabs: null,
          addTabs: null,
        }}
        nativeHandlers={{
          action: ({ id }) => {
            if (id === "open") {
              openExternal();
            } else if (id === "download") {
              download();
            }
          },
        }}
        actions={
          canDownload ? (
            <>
              {expand ? (
                <button
                  type="button"
                  onClick={expand}
                  data-sticker
                  data-sticker-size="md"
                  data-sticker-tone="neutral"
                  className={ACTION_CLASS}
                  aria-label={t("conversationShell.openInMainPane")}
                  title={t("conversationShell.openInMainPane")}
                >
                  <ExpandIcon className="size-3.5" />
                </button>
              ) : null}
              {ready && canOpenExternal ? (
                <button
                  type="button"
                  onClick={openExternal}
                  data-sticker
                  data-sticker-size="md"
                  data-sticker-tone="neutral"
                  className={ACTION_CLASS}
                  aria-label={t("conversationShell.openInDefaultApp")}
                  title={t("conversationShell.openInDefaultApp")}
                >
                  <AttachmentTaskGlyph task="open" attachmentId={attachmentId}>
                    <OpenExternalIcon className="size-3.5" />
                  </AttachmentTaskGlyph>
                </button>
              ) : null}
              <button
                type="button"
                onClick={download}
                data-sticker
                data-sticker-size="md"
                data-sticker-tone="neutral"
                className={ACTION_CLASS}
                aria-label={t("conversationShell.download")}
                title={t("conversationShell.download")}
              >
                <AttachmentDownloadGlyph attachmentId={attachmentId} />
              </button>
            </>
          ) : undefined
        }
      >
        <SidePanelHeaderTitle
          icon={<DocumentIcon className="size-3.5 shrink-0 text-text-muted" />}
          title={filename}
        />
      </SidePanelHeader>
      <AttachmentPreviewBody
        state={state}
        filename={filename}
        fallbackContentType={fallbackContentType}
        htmlZoom={htmlZoom}
        onPinch={onPinch}
      />
    </aside>
  );
}
