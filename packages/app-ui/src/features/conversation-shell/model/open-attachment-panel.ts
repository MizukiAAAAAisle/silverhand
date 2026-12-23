import type { AttachmentSnapshot } from "@silverhand/shared";
import { rememberAttachmentPreviewMeta } from "@/features/attachments/attachment-preview";

export type AttachmentPreviewInput = Pick<AttachmentSnapshot, "id" | "filename" | "content_type">;

/**
 * Command that opens an attachment in a conversation's Files side panel.
 * Records the caller's attachment metadata in the preview cache before
 * navigating to the ID-only route (`?pane=files.<id>`), keeping UI components
 * pure readers of that cache.
 */
export function openAttachmentPanelCommand(
  openRoute: (attachmentId: string, of: string) => void,
  attachment: AttachmentPreviewInput,
  of: string,
): void {
  rememberAttachmentPreviewMeta(attachment);
  openRoute(attachment.id, of);
}

/**
 * Collapse an open attachment tab into the conversation's Files side panel
 * through the same `openAttachmentPanel` command, closing the tab first so
 * the attachment is never shown in both places.
 */
export function collapseAttachmentTabToPanel(
  tab: { attachmentId: string; filename: string; contentType: string },
  closeTab: () => void,
  activateChat: () => void,
  openAttachmentPanel: (attachment: AttachmentPreviewInput) => void,
): void {
  closeTab();
  activateChat();
  openAttachmentPanel({
    id: tab.attachmentId,
    filename: tab.filename,
    content_type: tab.contentType,
  });
}
