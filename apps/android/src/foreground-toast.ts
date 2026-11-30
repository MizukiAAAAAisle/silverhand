import type { ToastNotice } from '@silverhand/client';

export type ToastTicket = { generation: string; sequence: number; id: string };
type ModeRequest = { generation: string; round: number; enabled: boolean; configured?: boolean };
type ModeReply =
  | { status: 'stale' }
  | { status: 'confirmed'; round: number; enabled: boolean; handoff?: ToastTicket; remainingMs?: number };
type Listener = { remove(): Promise<void> };

export interface ForegroundToastBridge {
  addListener(name: 'foregroundToastAction' | 'foregroundToastClosed', callback: (ticket: ToastTicket) => void): Promise<Listener>;
  foregroundToastSession(): Promise<{ generation?: string; configured: boolean }>;
  foregroundToastMode(input: ModeRequest): Promise<ModeReply>;
  foregroundToastShow(input: ToastTicket & Omit<ToastNotice, 'action'> & { action?: string }): Promise<{ status: 'shown' | 'unavailable' }>;
  foregroundToastCancel(input: ToastTicket): Promise<{ status: 'cleared' }>;
}

function confirmedWithin<T>(call: () => Promise<T>): Promise<T | undefined> {
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve(undefined), 650);
    Promise.resolve().then(call).then(
      value => { clearTimeout(timeout); resolve(value); },
      () => { clearTimeout(timeout); resolve(undefined); },
    );
  });
}

function sameTicket(first: ToastTicket | undefined, second: ToastTicket | undefined) {
  return !!first && !!second && first.generation === second.generation &&
    first.sequence === second.sequence && first.id === second.id;
}

export function createForegroundToast(
  bridge: ForegroundToastBridge,
  dom: { show(notice: ToastNotice, remainingMs?: number): void; dismiss(id?: string): void },
  native: (owns: boolean) => void,
  action: (id: string) => void,
  available: () => boolean,
) {
  let generation: string | undefined;
  let configured = false;
  let blockedByBanner = false;
  let disposed = false;
  let sequence = 0;
  let round = 0;
  let mode: ModeRequest | undefined;
  let listener: Promise<Listener[]> | undefined;
  let nativeItem: { ticket: ToastTicket; notice: ToastNotice; revision: number } | undefined;
  let revision = 0;
  let latestId: string | undefined;
  let quarantine: ToastTicket | undefined;
  let tail: Promise<void> = Promise.resolve();
  const active = () => !disposed && available();

  function ordered<T>(operation: () => Promise<T>): Promise<T> {
    const next = tail.then(operation);
    tail = next.then(() => {}, () => {});
    return next;
  }

  async function connect() {
    if (generation) return;
    if (!listener) {
      const subscriptions = [
        bridge.addListener('foregroundToastAction', ticket => {
          if (active() && !mode && nativeItem?.revision === revision && sameTicket(nativeItem.ticket, ticket)) action(ticket.id);
        }),
        bridge.addListener('foregroundToastClosed', ticket => {
          if (!sameTicket(nativeItem?.ticket, ticket)) return;
          nativeItem = undefined;
          native(false);
        }),
      ];
      const registration = Promise.all(subscriptions);
      listener = registration;
      void registration.catch(() => {
        if (listener === registration) listener = undefined;
        for (const request of subscriptions) void request.then(handle => handle.remove()).catch(() => {});
      });
    }
    if (!await confirmedWithin(() => listener!) || !active()) return;
    const session = await confirmedWithin(() => bridge.foregroundToastSession());
    if (!session || !active()) return;
    generation = session.generation;
    configured = session.configured;
    round = 0;
    quarantine = undefined;
    if (generation && configured && blockedByBanner) await change(false);
  }

  async function finishMode() {
    if (!mode) return;
    const request = mode;
    const apply = () => bridge.foregroundToastMode(request);
    const receipt = await confirmedWithin(apply) ?? await confirmedWithin(apply);
    if (receipt?.status !== 'confirmed' || receipt.round !== request.round || receipt.enabled !== request.enabled)
      throw new Error('Toast presentation change is unconfirmed');
    mode = undefined;
    configured = request.configured ?? configured;
    if (!receipt.enabled) {
      const item = nativeItem;
      nativeItem = undefined;
      quarantine = undefined;
      native(false);
      // Consuming the request clears it before DOM can render or emit an action.
      if (item && item.revision === revision && sameTicket(item.ticket, receipt.handoff) &&
        receipt.remainingMs !== undefined && receipt.remainingMs !== 0 && active())
        dom.show(item.notice, receipt.remainingMs);
    }
  }

  async function change(enabled: boolean, preference?: boolean) {
    await finishMode();
    if (!generation) throw new Error('Toast presentation is unavailable');
    mode = { generation, round: ++round, enabled, configured: preference };
    await finishMode();
  }

  async function clearNative(ticket: ToastTicket) {
    const cancel = () => bridge.foregroundToastCancel(ticket);
    const cleared = (await confirmedWithin(cancel) ?? await confirmedWithin(cancel))?.status === 'cleared';
    quarantine = cleared ? undefined : ticket;
    if (cleared) native(false);
    return cleared;
  }

  return {
    settings: {
      getEnabled: () => ordered(async () => { await connect(); await finishMode(); return configured; }),
      setEnabled: (enabled: boolean) => ordered(async () => {
        if (!active()) throw new Error('Toast presentation is unavailable');
        await connect();
        await change(enabled && !blockedByBanner, enabled);
        return configured;
      }),
    },
    setDomBanner(visible: boolean) {
      blockedByBanner = visible;
      return ordered(async () => {
        if (generation && configured) await change(!visible);
      });
    },
    show(notice: ToastNotice) {
      latestId = notice.id;
      const requested = ++revision;
      return ordered(async () => {
        if (!active()) return;
        await connect();
        try { await finishMode(); } catch { return; }
        if (!active() || requested !== revision) return;
        if (quarantine && !await clearNative(quarantine)) return;
        if (!generation || !configured || blockedByBanner) {
          dom.show(notice);
          return;
        }
        dom.dismiss();
        const ticket = { generation, sequence: ++sequence, id: notice.id };
        nativeItem = { ticket, notice, revision: requested };
        native(true);
        const reply = await confirmedWithin(() => bridge.foregroundToastShow({ ...notice, ...ticket, action: notice.action?.label }));
        if (reply?.status === 'shown' || !sameTicket(nativeItem?.ticket, ticket)) return;
        nativeItem = undefined;
        const cleared = await clearNative(ticket);
        if (cleared && reply?.status === 'unavailable' && active() && requested === revision) dom.show(notice);
      });
    },
    dismiss(id?: string) {
      if (id === undefined || latestId === id) {
        latestId = undefined;
        ++revision;
      }
      dom.dismiss(id);
      return ordered(async () => {
        try { await finishMode(); } catch { return; }
        const item = nativeItem;
        if (item && (id === undefined || item.ticket.id === id)) {
          nativeItem = undefined;
          await clearNative(item.ticket);
        }
        dom.dismiss(id);
      });
    },
    resume() {
      void ordered(async () => {
        mode = undefined;
        nativeItem = undefined;
        quarantine = undefined;
        generation = undefined;
        native(false);
      });
    },
    dispose() {
      disposed = true;
      void this.dismiss().catch(() => {});
      void listener?.then(handles => Promise.allSettled(handles.map(handle => handle.remove()))).catch(() => {});
    },
  };
}
