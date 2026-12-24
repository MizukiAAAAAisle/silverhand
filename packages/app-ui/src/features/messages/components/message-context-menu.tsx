import { Fragment, useRef, type ReactElement } from "react";
import { Slot } from "@radix-ui/react-slot";
import type { ContextMenuCapability } from "@silverhand/client";
import { useCoarsePointer } from "@/navigation/layout";
import "./message-context-menu.css";
import {
  BellOffIcon,
  BookmarkIcon,
  BookmarkRemoveIcon,
  CopyMarkdownIcon,
  MoreIcon,
  QuoteIcon,
  ShareLinkIcon,
  ThreadIcon,
  type IconComponent,
} from "@/icons";
import { iconMarkup } from "@/components/layout/native-page-bar";
import { getPlatform } from "@/platform";
import {
  AppContextMenu,
  AppContextMenuItem,
  AppContextMenuSeparator,
  AppDropdownMenu,
  AppDropdownMenuItem,
  AppDropdownMenuReactions,
  AppDropdownMenuSeparator,
} from "@/components/menus/app-context-menu";
import { cn } from "@/lib/cn";
import { QUICK_REACTIONS } from "./reaction-picker";
import { t } from "@/lib/i18n";

export interface MessageMenuActionProps {
  saved?: boolean;
  onCopyMarkdown?: () => void;
  onToggleSave?: () => void;
  onShare?: () => void;
  onUnfollowThread?: () => void;
  /** Touch only: on a fine-pointer device the row's own hover controls react. */
  onReact?: (emoji: string) => void;
  onQuoteReply?: () => void;
  onReplyInThread?: () => void;
}

/**
 * Right-click context menu for a single MessageItem row on fine-pointer
 * (mouse) devices. Wraps the row element via Radix's `asChild` so the row IS
 * the trigger — no extra DOM container, no hover affordance.
 *
 * On coarse-pointer (touch) devices this collapses to a transparent
 * passthrough so long-pressing `[data-message-body]` reaches WebView native
 * word selection directly; message actions live on `MessageActionsMenu` (an
 * explicit per-row `⋯` button) instead.
 *
 * Message actions are gated by callback presence:
 * - **Copy markdown** (`onCopyMarkdown`) — clipboard receives ONLY
 *   `message.content`; never include sender/time. Single-message
 *   semantic. Multi-message transcript export (with sender headers)
 *   is also clipboard-bound, but lives on the SelectionToolbar's
 *   "Copy markdown" button — see ChannelView.handleCopyMarkdownTranscript.
 * - **Save / Unsave** (`onToggleSave` + `saved`) — label switches
 *   based on current `saved` state. We never silently flip "Save"
 *   into a destructive unsave — Cindy's review constraint #2.
 * - **Share** (`onShare`) — enters multi-select mode with this
 *   message preselected. Hidden until the export pipeline lands
 *   (Cindy's "no half-baked Share entry" constraint), so callers
 *   in the unfinished commits omit `onShare` entirely.
 * - **Unfollow thread** (`onUnfollowThread`) — unsubscribe the human
 *   viewer from this message's reply cluster. Passed in only inside the
 *   ThreadPanel and only while the viewer is following, so it never
 *   shows on main-line rows or threads the viewer isn't subscribed to.
 *
 * If `trigger` ends up with no actions visible the entire wrapper
 * collapses to a transparent passthrough (no menu pops on right-click).
 */
export function MessageContextMenu({
  trigger,
  saved = false,
  onCopyMarkdown,
  onToggleSave,
  onShare,
  onUnfollowThread,
  onQuoteReply,
  onReplyInThread,
}: MessageMenuActionProps & {
  trigger: ReactElement;
}): JSX.Element {
  const touch = useCoarsePointer();
  const nativeMenu = getPlatform().contextMenu;
  // Touch rows keep native text selection; actions live on MessageActionsMenu.
  if (touch) return trigger;

  const sections = menuSections({
    quoteReply: onQuoteReply,
    replyInThread: onReplyInThread,
    saved,
    onCopyMarkdown,
    onToggleSave,
    onShare,
    onUnfollowThread,
  });
  if (sections.length === 0) return trigger;

  if (nativeMenu) {
    return (
      <NativeContextMenuTrigger trigger={trigger} menu={nativeMenu} sections={sections} />
    );
  }

  return (
    <AppContextMenu trigger={trigger}>
      {sections.map((section, index) => (
        <Fragment key={section[0]?.id}>
          {index > 0 ? <AppContextMenuSeparator /> : null}
          {section.map(({ id, label, Icon, run }) => (
            <AppContextMenuItem key={id} icon={<Icon className="size-3.5" />} onSelect={run}>
              {label}
            </AppContextMenuItem>
          ))}
        </Fragment>
      ))}
    </AppContextMenu>
  );
}

/**
 * Explicit per-message `⋯` menu trigger for touch devices, rendered outside
 * `[data-message-body]` so long-pressing the body stays purely native text
 * selection while every message action (reactions, quote reply, thread, save,
 * copy markdown, share, unfollow thread) remains one tap away.
 */
export function MessageActionsMenu({
  saved = false,
  onCopyMarkdown,
  onToggleSave,
  onShare,
  onUnfollowThread,
  onReact,
  onQuoteReply,
  onReplyInThread,
  className,
  onOpenChange,
}: MessageMenuActionProps & {
  className?: string;
  onOpenChange?: (open: boolean) => void;
}): JSX.Element | null {
  const nativeMenu = getPlatform().contextMenu;
  const sections = menuSections({
    quoteReply: onQuoteReply,
    replyInThread: onReplyInThread,
    saved,
    onCopyMarkdown,
    onToggleSave,
    onShare,
    onUnfollowThread,
  });
  if (!onReact && sections.length === 0) return null;

  // The system menu fits four emoji to its row.
  const reactions = onReact ? QUICK_REACTIONS.slice(0, nativeMenu ? 4 : 6) : [];
  const label = t("messages.moreActions");
  const buttonClassName = cn(
    "flex size-8 -my-0.5 shrink-0 select-none touch-manipulation [-webkit-touch-callout:none] items-center justify-center rounded-md text-text-muted transition-colors active:bg-bg-hover active:text-text-primary data-[state=open]:bg-bg-hover data-[state=open]:text-text-primary focus-outline",
    className,
  );

  if (nativeMenu) {
    const openNative = (event: React.MouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      onOpenChange?.(true);
      void showNativeMenu(
        nativeMenu,
        { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        reactions,
        sections,
        (emoji) => onReact?.(emoji),
      ).finally(() => onOpenChange?.(false));
    };
    return (
      <button
        type="button"
        data-message-menu-trigger
        aria-label={label}
        title={label}
        onClick={openNative}
        className={buttonClassName}
      >
        <MoreIcon className="size-4" />
      </button>
    );
  }

  return (
    <AppDropdownMenu
      align="end"
      side="bottom"
      openOnClick
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => event.preventDefault()}
      trigger={
        <button
          type="button"
          data-message-menu-trigger
          aria-label={label}
          title={label}
          className={buttonClassName}
        >
          <MoreIcon className="size-4" />
        </button>
      }
    >
      {onReact && reactions.length > 0 ? (
        <>
          <AppDropdownMenuReactions
            emojis={reactions}
            labelFor={(emoji) => t("messages.reactWith", { emoji })}
            onPick={onReact}
          />
          {sections.length > 0 ? <AppDropdownMenuSeparator /> : null}
        </>
      ) : null}
      {sections.map((section, index) => (
        <Fragment key={section[0]?.id}>
          {index > 0 ? <AppDropdownMenuSeparator /> : null}
          {section.map(({ id, label: itemLabel, Icon, run }) => (
            <AppDropdownMenuItem key={id} icon={<Icon className="size-3.5" />} onSelect={run}>
              {itemLabel}
            </AppDropdownMenuItem>
          ))}
        </Fragment>
      ))}
    </AppDropdownMenu>
  );
}

export type MenuAction = { id: string; label: string; Icon: IconComponent; run: () => void };

/** The message's actions in two groups: what the viewer does with the message
 * itself (reply, save, follow), then taking its content out (copy, share). One
 * list for the web menu and the native one. */
export function menuSections({
  quoteReply,
  replyInThread,
  saved,
  onCopyMarkdown,
  onToggleSave,
  onShare,
  onUnfollowThread,
}: {
  quoteReply?: () => void;
  replyInThread?: () => void;
  saved: boolean;
  onCopyMarkdown?: () => void;
  onToggleSave?: () => void;
  onShare?: () => void;
  onUnfollowThread?: () => void;
}): MenuAction[][] {
  const action = (
    id: string,
    label: string,
    Icon: IconComponent,
    run: (() => void) | undefined,
  ): MenuAction[] => (run ? [{ id, label, Icon, run }] : []);

  return [
    [
      ...action("quote-reply", t("messages.quoteReply"), QuoteIcon, quoteReply),
      ...action("reply", t("messages.replyInThread"), ThreadIcon, replyInThread),
      ...action(
        "save",
        saved ? t("messages.unsave") : t("messages.saveMessage"),
        saved ? BookmarkRemoveIcon : BookmarkIcon,
        onToggleSave,
      ),
      ...action("unfollow", t("messages.unfollowThread"), BellOffIcon, onUnfollowThread),
    ],
    [
      ...action("copy", t("messages.copyMarkdown"), CopyMarkdownIcon, onCopyMarkdown),
      ...action("share", t("messages.share"), ShareLinkIcon, onShare),
    ],
  ].filter((section) => section.length > 0);
}

function showNativeMenu(
  menu: ContextMenuCapability,
  point: { x: number; y: number },
  reactions: readonly string[],
  sections: MenuAction[][],
  onReact?: (emoji: string) => void,
): Promise<void> {
  return menu
    .show({
      point,
      reactions: reactions.map((emoji) => ({
        emoji,
        label: t("messages.reactWith", { emoji }),
      })),
      sections: sections.map((section) =>
        section.map(({ id, label, Icon }) => ({ id, label, icon: iconMarkup(Icon) })),
      ),
    })
    .then((choice) => {
      if (!choice) {
        return;
      }
      if (choice.kind === "react") {
        onReact?.(choice.emoji);
      } else {
        sections
          .flat()
          .find((action) => action.id === choice.id)
          ?.run();
      }
    })
    .catch(() => {});
}

/**
 * Secondary-click trigger for the platform's own context menu (e.g. pointer
 * device when a native context menu capability is present).
 */
function NativeContextMenuTrigger({
  trigger,
  menu,
  sections,
}: {
  trigger: ReactElement;
  menu: ContextMenuCapability;
  sections: MenuAction[][];
}): JSX.Element {
  const latest = useRef({ sections });
  latest.current = { sections };

  return (
    <Slot
      onContextMenu={(event) => {
        event.preventDefault();
        void showNativeMenu(
          menu,
          { x: event.clientX, y: event.clientY },
          [],
          latest.current.sections,
        );
      }}
    >
      {trigger}
    </Slot>
  );
}
