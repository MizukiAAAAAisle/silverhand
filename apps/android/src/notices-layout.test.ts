// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { ForegroundBannerBridge, NativeBannerLayoutEvent } from './foreground-banner';
import type { ForegroundToastBridge } from './foreground-toast';
import { createAndroidNotices } from './notices';

const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
let notices: ReturnType<typeof createAndroidNotices>;

afterEach(() => {
  notices?.dispose();
  document.body.replaceChildren();
  if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport);
  else Reflect.deleteProperty(window, 'visualViewport');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup(toastBridge?: ForegroundToastBridge) {
  vi.useFakeTimers();
  const viewport = Object.assign(new EventTarget(), { offsetTop: 40, height: 550, scale: 2 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(2);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 320, 55));
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(55);
  let onLayout: (event: NativeBannerLayoutEvent) => void = () => {};
  const bridge: ForegroundBannerBridge = {
    async addListener(name, callback) {
      if (name === 'foregroundBannerLayout') onLayout = callback as typeof onLayout;
      return { remove: async () => {} };
    },
    foregroundBannerSession: async () => ({ generation: 'page' }),
    foregroundBannerShow: async () => ({ status: 'shown' }),
    foregroundBannerAvatar: async () => {},
    foregroundBannerCancel: async () => ({ status: 'may-have-shown' }),
  };
  notices = createAndroidNotices(document, bridge, toastBridge);
  const show = (id: string) => notices.banner.show({ id, title: id });
  const layout = (sequence: number, bottomPx: number | null, viewportBottomPx = 2200) => onLayout({
    generation: 'page', sequence, layout: bottomPx === null ? null : { bottomPx, viewportBottomPx },
  });
  const toast = () => document.querySelector<HTMLElement>('.android-notice-toast')!;
  const offset = () => document.querySelector<HTMLElement>('.android-notices')?.style.getPropertyValue('--native-banner-offset') ?? '';
  return { show, layout, toast, offset, viewport };
}

it('keeps the toast below a replacement after both stale close and stale geometry events', async () => {
  const { show, layout, toast, offset } = setup();
  await notices.toast.show({ id: 'toast', title: 'Toast', tone: 'neutral' });
  await show('A');
  layout(1, 400);
  expect(toast().hidden).toBe(false);
  // At 2x device density and 2x visual zoom: card bottom=100, unshifted DOM top=60−40.
  expect(offset()).toBe('88px');
  await show('B');
  layout(2, 520);
  expect(offset()).toBe('118px');
  layout(1, null);
  expect(offset()).toBe('118px');
  layout(1, 400);
  expect(offset()).toBe('118px');
  layout(2, null);
  expect(offset()).toBe('');
  expect(toast().hidden).toBe(false);
});

it('starts the latest waiting toast at full duration only when it fits', async () => {
  const { show, layout, toast } = setup();
  await show('A');
  layout(1, 520, 500);
  await notices.toast.show({ id: 'dismissed', title: 'Dismissed', tone: 'neutral' });
  await notices.toast.dismiss('dismissed');
  layout(1, null);
  expect(toast().hidden).toBe(true);

  await show('B');
  layout(2, 520, 500);
  await notices.toast.show({ id: 'old', title: 'Old', tone: 'neutral' });
  vi.advanceTimersByTime(4000);
  expect(toast().hidden).toBe(true);
  await notices.toast.show({ id: 'new', title: 'New', tone: 'neutral' });
  vi.advanceTimersByTime(3500);
  expect(toast().hidden).toBe(true);
  layout(2, null);
  expect(toast().hidden).toBe(false);
  expect(toast().textContent).toContain('New');
  vi.advanceTimersByTime(2999);
  expect(toast().hidden).toBe(false);
  vi.advanceTimersByTime(1);
  expect(toast().hidden).toBe(true);
});

it('resumes a visible toast with exactly two seconds left after a short viewport', async () => {
  const { show, layout, toast } = setup();
  await show('A');
  layout(1, 400);
  await notices.toast.show({ id: 'existing', title: 'Existing', tone: 'neutral' });
  vi.advanceTimersByTime(1000);
  layout(1, 520, 500);
  expect(toast().hidden).toBe(true);
  vi.advanceTimersByTime(2000);
  layout(1, 400);
  expect(toast().hidden).toBe(false);
  vi.advanceTimersByTime(1999);
  expect(toast().hidden).toBe(false);
  vi.advanceTimersByTime(1);
  expect(toast().hidden).toBe(true);
});

it('resumes with the actual budget left across repeated short viewport changes', async () => {
  const { show, layout, toast } = setup();
  await show('A');
  layout(1, 400);
  await notices.toast.show({ id: 'existing', title: 'Existing', tone: 'neutral' });
  vi.advanceTimersByTime(1000);
  layout(1, 520, 500);
  expect(toast().hidden).toBe(true);
  vi.advanceTimersByTime(2000);
  layout(1, 400);
  vi.advanceTimersByTime(500);
  layout(1, 520, 500);
  expect(toast().hidden).toBe(true);
  vi.advanceTimersByTime(1500);
  layout(1, null);
  vi.advanceTimersByTime(1499);
  expect(toast().hidden).toBe(false);
  vi.advanceTimersByTime(1);
  expect(toast().hidden).toBe(true);
});

it('hands a short-window toast to DOM once and ignores a replaced banner layout across a rapid reopen', async () => {
  const nativeShow = vi.fn<ForegroundToastBridge['foregroundToastShow']>().mockResolvedValue({ status: 'shown' });
  const bridge: ForegroundToastBridge = {
    addListener: async () => ({ remove: async () => {} }),
    foregroundToastSession: async () => ({ generation: 'toast-owner', configured: true }),
    foregroundToastShow: nativeShow,
    foregroundToastCancel: async () => ({ status: 'cleared' }),
    foregroundToastMode: async ({ round, enabled }) => ({ status: 'confirmed', round, enabled,
      ...(enabled ? {} : { handoff: { generation: 'toast-owner', sequence: 1, id: 'waiting' }, remainingMs: 2000 }),
    }),
  };
  const { show, layout, toast, offset } = setup(bridge);
  await show('A');
  layout(1, 400);
  await show('B');
  layout(2, 520, 500);
  await notices.toast.show({ id: 'waiting', title: 'Waiting for room', tone: 'neutral' });
  expect(offset()).toBe('');
  await Promise.all([notices.toastPresentation!.setEnabled(false), notices.toastPresentation!.setEnabled(true)]);
  expect(toast().dataset.noticeId).toBe('waiting');
  expect(toast().hidden).toBe(true);
  layout(1, null);
  layout(1, 400);
  vi.advanceTimersByTime(5000);
  expect(toast().hidden).toBe(true);
  expect(nativeShow).toHaveBeenCalledTimes(1);
  layout(2, 520, 2200);
  expect(toast().hidden).toBe(false);
  expect(offset()).toBe('118px');
  vi.advanceTimersByTime(500);
  layout(2, 520, 500);
  vi.advanceTimersByTime(1500);
  layout(2, null);
  vi.advanceTimersByTime(1499);
  expect(toast().hidden).toBe(false);
  vi.advanceTimersByTime(1);
  expect(toast().hidden).toBe(true);
});
