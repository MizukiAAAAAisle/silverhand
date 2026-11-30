import type {
  BannerCapability,
  BannerNotice,
  ToastCapability,
  ToastNotice,
} from '@silverhand/client';
import { createForegroundBanner, type ForegroundBannerBridge, type NativeBannerLayout } from './foreground-banner';

import { createForegroundToast, type ForegroundToastBridge } from './foreground-toast';

type Notice = BannerNotice | ToastNotice;
type Kind = 'banner' | 'toast';

/** Android-local presentation. The shared caller still decides when and what to show. */
export function createAndroidNotices(
  doc: Document = document,
  bridge?: ForegroundBannerBridge,
  toastBridge?: ForegroundToastBridge,
) {
  const host = doc.createElement('aside');
  host.className = 'android-notices';
  const listeners = {
    banner: new Set<Parameters<BannerCapability['subscribe']>[0]>(),
    toast: new Set<Parameters<ToastCapability['subscribe']>[0]>(),
  };
  let disposed = false;

  function slot(kind: Kind, onDismiss?: () => void) {
    const card = doc.createElement('div');
    card.className = `android-notice android-notice-${kind}`;
    card.hidden = true;
    const content = doc.createElement(kind === 'banner' ? 'button' : 'div');
    if (kind === 'banner') (content as HTMLButtonElement).type = 'button';
    content.className = 'android-notice-content';
    const icon = doc.createElement('span');
    icon.className = 'android-notice-icon';
    icon.setAttribute('aria-hidden', 'true');
    const text = doc.createElement('span');
    text.className = 'android-notice-text';
    const title = doc.createElement('strong');
    const subtitle = doc.createElement('span');
    subtitle.className = 'android-notice-subtitle';
    const body = doc.createElement('span');
    body.className = 'android-notice-body';
    text.append(title, subtitle, body);
    content.append(icon, text);
    const action = doc.createElement('button');
    action.type = 'button';
    action.className = 'android-notice-action';
    const close = doc.createElement('button');
    close.type = 'button';
    close.className = 'android-notice-close';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.textContent = '×';
    // A separate live region keeps announcements distinct from focusable buttons.
    const live = doc.createElement('span');
    live.className = 'android-notice-announcement';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('aria-atomic', 'true');
    card.append(content, action, close);
    host.append(card, live);
    let current: Notice | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let lifetime = 0;
    let remaining = 0;
    let transferred = false;
    let runningSince: number | undefined;
    let scheduledFor = 0;
    let deferredRemaining: number | undefined;
    let keyboardFocusTarget: Element | undefined;
    let pointerFocusTarget: Element | undefined;
    let hover = false;
    let pointer: { id: number; x: number; y: number; moved: boolean; startedAt: number } | undefined;
    let suppressClick = false;

    function cancelTimer() {
      clearTimeout(timer);
      timer = undefined;
      runningSince = undefined;
    }
    function pauseTimer() {
      if ((kind === 'banner' || transferred) && runningSince !== undefined)
        remaining = Math.max(0, remaining - (performance.now() - runningSince));
      cancelTimer();
    }
    function dismiss(id?: string) {
      if (!current || (id !== undefined && id !== current.id)) return;
      cancelTimer();
      current = undefined;
      deferredRemaining = undefined;
      keyboardFocusTarget = undefined;
      pointerFocusTarget = undefined;
      pointer = undefined;
      card.hidden = true;
      card.style.transform = '';
      live.textContent = '';
      onDismiss?.();
    }
    function schedule(toastBudget = lifetime) {
      pauseTimer();
      const focused = kind === 'banner'
        ? keyboardFocusTarget !== undefined && keyboardFocusTarget === doc.activeElement
        : card.contains(doc.activeElement);
      if (!current || !lifetime || deferredRemaining !== undefined || pointer || hover || focused) return;
      scheduledFor = kind === 'banner' || transferred ? remaining : toastBudget;
      runningSince = performance.now();
      timer = setTimeout(() => dismiss(), scheduledFor);
    }
    function announce() {
      const text = [title.textContent, subtitle.textContent, body.textContent].filter(Boolean).join(', ');
      if (live.textContent !== text) live.textContent = text;
    }

    function fit(availableHeight?: number, pageHeight?: number) {
      if (!current) return;
      const limit = availableHeight ?? (transferred ? pageHeight : undefined);
      const wasHidden = card.hidden;
      // Measure the laid-out card even if the previous pass postponed it.
      card.hidden = false;
      const mustWait = limit !== undefined && (limit <= 0 || card.offsetHeight > limit);
      card.hidden = wasHidden;
      if (mustWait) {
        if (deferredRemaining === undefined) {
          // Only a layout deferral preserves elapsed toast time. The existing
          // hover/focus paths still restart the ordinary toast lifetime.
          deferredRemaining = transferred
            ? remaining
            : runningSince === undefined ? lifetime : Math.max(0, scheduledFor - (performance.now() - runningSince));
          if (transferred) pauseTimer();
          else cancelTimer();
          pointer = undefined;
          hover = false;
          card.style.transform = '';
          card.hidden = true;
          const focused = doc.activeElement;
          if (focused instanceof HTMLElement && card.contains(focused)) focused.blur();
          live.textContent = '';
        }
      } else if (deferredRemaining !== undefined) {
        const budget = deferredRemaining;
        deferredRemaining = undefined;
        card.hidden = false;
        announce();
        schedule(budget);
      }
    }

    close.onclick = () => dismiss();
    if (kind === 'banner')
      content.onclick = () => {
        if (!current) return;
        const id = current.id;
        dismiss();
        for (const handler of listeners.banner) handler({ kind: 'open', id });
      };
    action.onclick = () => {
      if (!current || !('action' in current) || !current.action) return;
      // Shared UI owns preventDefault/keep-open and dismiss(id) after this event.
      const id = current.id;
      for (const handler of listeners.toast) handler({ kind: 'action', id });
    };
    card.addEventListener(
      'click',
      (event) => {
        // A drag must never activate a button at its end or leak to the app below.
        if (suppressClick && event.detail > 0) {
          event.preventDefault();
          event.stopImmediatePropagation();
          suppressClick = false;
        }
      },
      true,
    );
    card.addEventListener('click', (event) => event.stopPropagation());
    card.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      if (kind === 'banner') {
        pointerFocusTarget = (event.target as Element).closest('button') ?? event.target as Element;
      }
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, startedAt: performance.now() };
      pauseTimer();
      // Capture on the original button so a tap retains its normal click target.
      (event.target as Element).setPointerCapture?.(event.pointerId);
    });
    card.addEventListener('pointermove', (event) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const dy = event.clientY - pointer.y;
      pointer.moved ||= Math.abs(dy) > 8 || Math.abs(event.clientX - pointer.x) > 8;
      card.style.transform = `translateY(${Math.min(0, dy)}px)`;
    });
    const end = (event: PointerEvent) => {
      if (!pointer || pointer.id !== event.pointerId) return;
      const dismissing = event.type === 'pointerup' && event.clientY - pointer.y < -24;
      // A held touch is a pause gesture, not an open-on-release tap.
      suppressClick = pointer.moved || (kind === 'banner' &&
        (event.type !== 'pointerup' || performance.now() - pointer.startedAt >= 500));
      pointer = undefined;
      card.style.transform = '';
      if (dismissing) dismiss();
      else schedule();
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
    if (kind === 'banner') card.addEventListener('lostpointercapture', end);
    card.addEventListener('focusin', () => {
      // Touch focus may arrive after release. Preserve a pre-existing keyboard
      // owner, but do not turn pointer-origin focus into a new keyboard pause.
      if (kind === 'banner' && doc.activeElement !== pointerFocusTarget)
        keyboardFocusTarget = doc.activeElement ?? undefined;
      if (kind === 'toast' || keyboardFocusTarget === doc.activeElement) pauseTimer();
    });
    card.addEventListener('focusout', () => queueMicrotask(() => {
      if (keyboardFocusTarget !== doc.activeElement) keyboardFocusTarget = undefined;
      if (!card.contains(doc.activeElement)) pointerFocusTarget = undefined;
      schedule();
    }));
    card.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse') {
        hover = true;
        pauseTimer();
      }
    });
    card.addEventListener('pointerleave', (event) => {
      if (event.pointerType === 'mouse') {
        hover = false;
        schedule();
      }
    });
    // Tab may originate outside this card, including after a cancelled gesture.
    // Keyboard ownership is independent of the next pointer-click suppression.
    const onKeyboardNavigation = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      pointerFocusTarget = undefined;
      if (card.contains(doc.activeElement)) {
        keyboardFocusTarget = doc.activeElement ?? undefined;
        pauseTimer();
      }
    };
    if (kind === 'banner') doc.addEventListener('keydown', onKeyboardNavigation, true);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        dismiss();
      }
    });

    function show(next: Notice, budget?: number) {
      if (disposed || doc.visibilityState === 'hidden') return;
      if (!host.isConnected) doc.body.append(host);
      cancelTimer();
      deferredRemaining = undefined;
      current = next;
      transferred = budget !== undefined;
      // A pointer already down belongs to the previous notice, not this id.
      suppressClick = !!pointer;
      pointer = undefined;
      card.style.transform = '';
      card.dataset.noticeId = next.id;
      title.textContent = next.title;
      subtitle.textContent = 'subtitle' in next ? (next.subtitle ?? '') : '';
      body.textContent = 'tone' in next ? (next.description ?? '') : (next.body ?? '');
      subtitle.hidden = !subtitle.textContent;
      body.hidden = !body.textContent;
      icon.replaceChildren();
      icon.classList.remove('android-notice-ground');
      icon.dataset.tone = 'neutral';
      if ('tone' in next) {
        card.dataset.tone = next.tone;
        icon.dataset.tone = next.glyph === 'offline' ? 'neutral' : next.tone;
        icon.textContent = { success: '✓', error: '!', warning: '⚠', neutral: '' }[next.tone];
        if (next.glyph === 'offline') {
          icon.textContent = '';
          const glyph = doc.createElement('span');
          glyph.className = 'android-notice-mask';
          glyph.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2"><path d="M2 2l20 20M2 8a16 16 0 0 1 2-1M8 5a16 16 0 0 1 14 3M5 12a11 11 0 0 1 3-2M14 10a11 11 0 0 1 5 2M8.5 15.5a5 5 0 0 1 7 0"/><circle cx="12" cy="19" r="1"/></svg>')}")`;
          icon.append(glyph);
        }
        action.textContent = next.action?.label ?? '';
        action.hidden = !next.action;
        lifetime = next.sticky ? 0 : next.tone === 'error' ? 4500 : 3000;
      } else {
        action.hidden = true;
        lifetime = 8000;
        if (next.icon) {
          if ('image' in next.icon) {
            const image = doc.createElement('img');
            image.alt = '';
            image.src = next.icon.image;
            image.className = 'android-notice-avatar';
            image.onerror = () => image.remove();
            icon.append(image);
          } else {
            const glyph = doc.createElement('span');
            glyph.className = 'android-notice-mask';
            icon.classList.toggle('android-notice-ground', !!next.icon.ground);
            // Isolated SVG image, tinted by the application theme. Never innerHTML.
            glyph.style.maskImage = `url("data:image/svg+xml,${encodeURIComponent(next.icon.glyph)}")`;
            icon.append(glyph);
          }
        }
      }
      icon.hidden = !icon.hasChildNodes();
      card.hidden = false;
      // Updating the same progress toast keeps its DOM and focus.
      remaining = budget === undefined ? lifetime : Math.max(0, budget);
      if (kind === 'toast') arrangeToast();
      if (!card.hidden) {
        announce();
        schedule();
      }
    }
    return { show, dismiss, fit, card, dispose() {
      if (kind === 'banner') doc.removeEventListener('keydown', onKeyboardNavigation, true);
    } };
  }
  const bannerSlot = slot('banner', () => {
    void nativeToast?.setDomBanner(false).catch(() => {});
    refreshToastBaseline();
  });
  const toastSlot = slot('toast');
  let nativeLayout: NativeBannerLayout | null | undefined;
  let appliedOffset = 0;
  let nativeToastOwnsSlot = false;
  let baselineTop: number | undefined;
  const view = doc.defaultView;
  const viewport = view?.visualViewport;
  const arrangeToast = () => {
    if (nativeToastOwnsSlot) return;
    let offset = 0;
    let availableHeight: number | undefined = nativeLayout === null ? 0 : undefined;
    if (nativeLayout && view && host.isConnected) {
      const scale = view.devicePixelRatio * (viewport?.scale ?? 1);
      // The flex host stays fixed while its toast margin creates the gap.
      baselineTop ??= host.getBoundingClientRect().top;
      const topVisual = baselineTop - (viewport?.offsetTop ?? 0);
      offset = Math.max(0, nativeLayout.bottomPx / scale + 8 - topVisual);
      const visibleBottom = Math.min(nativeLayout.viewportBottomPx / scale, viewport?.height ?? view.innerHeight);
      availableHeight = visibleBottom - (topVisual + offset) - 8;
    }
    if ((offset === 0 && appliedOffset !== 0) || Math.abs(offset - appliedOffset) > 0.5) {
      appliedOffset = offset;
      if (offset) host.style.setProperty('--native-banner-offset', `${offset}px`);
      else host.style.removeProperty('--native-banner-offset');
    }
    let pageHeight: number | undefined;
    if (availableHeight === undefined && view && host.isConnected) {
      const top = bannerSlot.card.hidden
        ? host.getBoundingClientRect().top : bannerSlot.card.getBoundingClientRect().bottom + 8;
      pageHeight = (viewport?.height ?? view.innerHeight) - (top - (viewport?.offsetTop ?? 0)) - 8;
    }
    toastSlot.fit(availableHeight, pageHeight);
  };
  const refreshToastBaseline = () => {
    baselineTop = undefined;
    arrangeToast();
  };
  const resize = bridge && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(refreshToastBaseline) : undefined;
  if (bridge) {
    resize?.observe(host);
    resize?.observe(toastSlot.card);
    view?.addEventListener('resize', refreshToastBaseline);
    viewport?.addEventListener('resize', refreshToastBaseline);
    viewport?.addEventListener('scroll', arrangeToast);
  }
  const nativeToast = toastBridge && createForegroundToast(toastBridge, toastSlot, owns => {
    nativeToastOwnsSlot = owns;
    if (owns) {
      appliedOffset = 0;
      host.style.removeProperty('--native-banner-offset');
    }
    refreshToastBaseline();
  }, id => {
    for (const handler of listeners.toast) handler({ kind: 'action', id });
  }, () => !disposed && doc.visibilityState !== 'hidden');
  let domBannerRequest = 0;
  const foreground = bridge && createForegroundBanner(bridge, {
    show(notice) {
      if (!nativeToast) { bannerSlot.show(notice); return; }
      const request = ++domBannerRequest;
      void nativeToast.setDomBanner(true).then(() => {
        if (request === domBannerRequest) {
          bannerSlot.show(notice);
          if (bannerSlot.card.hidden) void nativeToast.setDomBanner(false).catch(() => {});
          refreshToastBaseline();
        }
      }).catch(() => {});
    },
    dismiss() {
      ++domBannerRequest;
      if (bannerSlot.card.hidden) void nativeToast?.setDomBanner(false).catch(() => {});
      bannerSlot.dismiss();
    },
  }, id => {
    for (const handler of listeners.banner) handler({ kind: 'open', id });
  }, () => !disposed && doc.visibilityState !== 'hidden', layout => {
    nativeLayout = layout;
    refreshToastBaseline();
  });
  const clearBanner = foreground?.clear ?? bannerSlot.dismiss;
  const clear = () => {
    clearBanner();
    toastSlot.dismiss();
    void nativeToast?.dismiss().catch(() => {});
  };
  const onVisibility = () => {
    if (doc.visibilityState === 'hidden') clear();
  };
  doc.addEventListener('visibilitychange', onVisibility);
  const banner: BannerCapability = {
    show: foreground?.show ?? (async notice => bannerSlot.show(notice)),
    subscribe: async (handler) => {
      if (!disposed) listeners.banner.add(handler);
      return () => {
        listeners.banner.delete(handler);
        if (!listeners.banner.size) clearBanner();
      };
    },
  };
  const toast: ToastCapability = {
    show: nativeToast?.show ?? (async (notice) => toastSlot.show(notice)),
    dismiss: nativeToast?.dismiss ?? (async (id) => toastSlot.dismiss(id)),
    subscribe: async (handler) => {
      if (!disposed) listeners.toast.add(handler);
      return () => {
        listeners.toast.delete(handler);
      };
    },
  };
  return {
    banner,
    toast,
    clear,
    toastPresentation: nativeToast?.settings,
    resume() {
      foreground?.resume();
      nativeToast?.resume();
    },
    dispose() {
      disposed = true;
      foreground?.dispose();
      nativeToast?.dispose();
      bannerSlot.dismiss();
      toastSlot.dismiss();
      bannerSlot.dispose();
      toastSlot.dispose();
      doc.removeEventListener('visibilitychange', onVisibility);
      listeners.banner.clear();
      listeners.toast.clear();
      resize?.disconnect();
      view?.removeEventListener('resize', refreshToastBaseline);
      viewport?.removeEventListener('resize', refreshToastBaseline);
      viewport?.removeEventListener('scroll', arrangeToast);
      host.remove();
    },
  };
}
