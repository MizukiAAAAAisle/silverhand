import type { BannerNotice } from '@silverhand/client';

export type BannerTicket = { generation: string; sequence: number };
export type BannerOpen = BannerTicket & { id: string };
export type NativeBannerLayout = { bottomPx: number; viewportBottomPx: number };
export type NativeBannerLayoutEvent = BannerTicket & { layout: NativeBannerLayout | null };
type BannerEvents = {
  foregroundBannerOpened: BannerOpen;
  foregroundBannerLayout: NativeBannerLayoutEvent;
};
type BannerListener = { remove(): Promise<void> };
type Session = { generation: string } | { safeFallback: true };
type CancelResult = 'never-shown' | 'may-have-shown' | 'superseded';
type ShowResult = 'shown' | 'never-shown' | 'superseded' | 'expired';

export interface ForegroundBannerBridge {
  addListener<K extends keyof BannerEvents>(name: K, callback: (event: BannerEvents[K]) => void): Promise<BannerListener>;
  foregroundBannerSession(): Promise<Session>;
  foregroundBannerShow(notice: BannerTicket & Pick<BannerNotice, 'id' | 'title' | 'subtitle' | 'body'> & { avatarPending: boolean }): Promise<{ status: ShowResult }>;
  foregroundBannerAvatar(input: BannerOpen & { imageBase64?: string }): Promise<void>;
  foregroundBannerCancel(ticket: BannerTicket): Promise<{ status: CancelResult }>;
}

function within<T>(operation: () => Promise<T>, milliseconds: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(undefined), milliseconds);
    Promise.resolve().then(operation).then(
      value => { clearTimeout(timeout); resolve(value); },
      () => { clearTimeout(timeout); resolve(undefined); },
    );
  });
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

async function avatarBytes(image: string): Promise<string | undefined> {
  if (image.startsWith('data:image/svg+xml;charset=utf-8,') && image.length <= 48_000) {
    // Shared agent icons are local SVG images. Render the source as an image,
    // then send only the bounded raster through the bridge.
    const element = new Image();
    element.src = image;
    await element.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 144;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(element, 0, 0, 144, 144);
    return canvas.toDataURL('image/png').split(',')[1];
  }
  const raster = /^data:image\/(?:png|jpeg|webp|gif);base64,(.+)$/s.exec(image);
  const encoded = raster?.[1];
  if (encoded) return encoded.length <= Math.ceil(MAX_IMAGE_BYTES / 3) * 4 ? encoded : undefined;
  if (!image.startsWith(`blob:${location.origin}/`)) return undefined;
  const response = await fetch(image);
  if (!response.ok) return undefined;
  const blob = await response.blob();
  if (blob.size > MAX_IMAGE_BYTES) return undefined;
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onerror = () => resolve(undefined);
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result.split(',')[1] : undefined);
    reader.readAsDataURL(blob);
  });
}

/** The fallback renderer is only entered while native is known to own no window. */
export function createForegroundBanner(
  bridge: ForegroundBannerBridge,
  dom: { show(notice: BannerNotice): void; dismiss(): void },
  open: (id: string) => void,
  available: () => boolean,
  placeToast?: (layout: NativeBannerLayout | null | undefined) => void,
) {
  let lifetimeEnded = false;
  let sequence = 0;
  let current: { sequence: number; generation?: string; id: string } | undefined;
  let generation: string | undefined;
  let listener: Promise<BannerListener> | undefined;
  let layoutTicket: BannerTicket | undefined;
  let connection: Promise<Session | undefined> | undefined;
  const active = () => !lifetimeEnded && available();

  function ownsLayout(ticket: BannerTicket) {
    return layoutTicket?.generation === ticket.generation && layoutTicket.sequence === ticket.sequence;
  }

  function releaseLayout(ticket: BannerTicket) {
    if (!ownsLayout(ticket)) return;
    layoutTicket = undefined;
    placeToast?.(undefined);
  }

  function onLayout(event: NativeBannerLayoutEvent) {
    if (!ownsLayout(event)) return;
    if (event.layout) placeToast?.(event.layout);
    else releaseLayout(event);
  }

  function onOpened(event: BannerOpen) {
    if (!active() || !current || event.generation !== current.generation ||
      event.sequence !== current.sequence || event.id !== current.id) return;
    current = undefined;
    releaseLayout(event);
    open(event.id);
  }

  async function connect() {
    if (!listener) {
      const subscriptions = [
        Promise.resolve().then(() => bridge.addListener('foregroundBannerOpened', onOpened)),
      ];
      if (placeToast) subscriptions.push(
        Promise.resolve().then(() => bridge.addListener('foregroundBannerLayout', onLayout)),
      );
      const registration = Promise.all(subscriptions).then(handles => ({
        async remove() { await Promise.allSettled(handles.map(handle => handle.remove())); },
      }));
      listener = registration;
      void registration.catch(() => {
        if (listener === registration) listener = undefined;
        for (const subscription of subscriptions)
          void subscription.then(handle => handle.remove()).catch(() => {});
      });
    }
    // Until the listener is live, no show request may enter the native renderer.
    if (!await within(() => listener!, 500) || lifetimeEnded) return undefined;
    // Share one pending handshake across a burst. Its result never sends a show by itself.
    connection ??= within(() => bridge.foregroundBannerSession(), 500);
    const handshake = connection;
    const result = await handshake;
    if (handshake !== connection) return undefined;
    generation = result && 'generation' in result ? result.generation : undefined;
    if (!generation) connection = undefined;
    return result;
  }

  function clear() {
    current = undefined;
    dom.dismiss();
    const through = ++sequence;
    const owner = generation;
    const ticket = layoutTicket;
    if (owner) void within(() => bridge.foregroundBannerCancel({ generation: owner, sequence: through }), 650)
      .then(reply => {
        if (ticket && reply && reply.status !== 'superseded') releaseLayout(ticket);
      });
  }

  return {
    async show(notice: BannerNotice) {
      if (!active()) return;
      const request = { sequence: ++sequence, id: notice.id, generation: undefined as string | undefined };
      current = request;
      const session = generation ? { generation } : await connect();
      if (!active() || current !== request || !session) return;
      if (!('generation' in session)) {
        dom.show(notice);
        return;
      }
      dom.dismiss();
      const ticket = { sequence: request.sequence, generation: session.generation };
      request.generation = ticket.generation;
      layoutTicket = ticket;
      // Hold the toast while the new native window is being measured.
      placeToast?.(null);
      const { id, title, subtitle, body } = notice;
      const image = notice.icon && 'image' in notice.icon ? notice.icon.image : undefined;
      const reply = await within(() => bridge.foregroundBannerShow({
        ...ticket, id, title, subtitle, body, avatarPending: !!image,
      }), 650);
      if (!active() || current !== request) return;
      if (reply?.status === 'shown') {
        if (image) void within(() => avatarBytes(image), 1000).then(imageBase64 => {
          if (active() && current === request) void within(() =>
            bridge.foregroundBannerAvatar({ ...ticket, id, imageBase64 }), 650);
        });
        return;
      }
      if (reply?.status === 'superseded') {
        releaseLayout(ticket);
        return;
      }
      if (reply?.status === 'expired') {
        releaseLayout(ticket);
        generation = undefined;
        connection = undefined;
        return;
      }
      const canceled = reply?.status === 'never-shown'
        ? undefined : await within(() => bridge.foregroundBannerCancel(ticket), 650);
      if (reply?.status === 'never-shown' || canceled?.status === 'never-shown' ||
        canceled?.status === 'may-have-shown') releaseLayout(ticket);
      const safe = reply?.status === 'never-shown' || canceled?.status === 'never-shown';
      if (safe && active() && current === request) {
        current = undefined;
        dom.show(notice);
      }
    },
    clear,
    resume() {
      current = undefined;
      dom.dismiss();
      if (layoutTicket) releaseLayout(layoutTicket);
      generation = undefined;
      connection = undefined;
    },
    dispose() {
      lifetimeEnded = true;
      clear();
      if (layoutTicket) releaseLayout(layoutTicket);
      void listener?.then(handle => handle.remove()).catch(() => {});
    },
  };
}
