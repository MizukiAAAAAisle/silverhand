import { describe, expect, it, vi } from 'vitest';
import type { ToastNotice } from '@silverhand/client';
import { createForegroundToast, type ForegroundToastBridge, type ToastTicket } from './foreground-toast';

const notice: ToastNotice = { id: 'same', title: 'Waiting', tone: 'neutral' };

function harness() {
  const handlers = new Map<string, (ticket: ToastTicket) => void>();
  const bridge: ForegroundToastBridge = {
    addListener: vi.fn(async (name, handler) => { handlers.set(name, handler); return { remove: async () => {} }; }),
    foregroundToastSession: vi.fn(async () => ({ generation: 'host', configured: true })),
    foregroundToastShow: vi.fn(async () => ({ status: 'shown' as const })),
    foregroundToastCancel: vi.fn(async () => ({ status: 'cleared' as const })),
    foregroundToastMode: vi.fn(async input => input.enabled
      ? { status: 'confirmed' as const, enabled: true, round: input.round }
      : { status: 'confirmed' as const, enabled: false, round: input.round,
        handoff: { generation: 'host', sequence: 1, id: 'same' }, remainingMs: 2000 }),
  };
  const dom = { show: vi.fn(), dismiss: vi.fn() };
  const native = vi.fn();
  const action = vi.fn();
  const toast = createForegroundToast(bridge, dom, native, action, () => true);
  return { handlers, bridge, dom, native, action, toast };
}

describe('native toast bridge ownership', () => {
  it('waits for removal, retries the same round, and leaves the handed-off item in DOM when reopened', async () => {
    const { toast, bridge, dom, native, handlers, action } = harness();
    await toast.show(notice);
    expect(dom.show).not.toHaveBeenCalled();
    vi.mocked(bridge.foregroundToastMode).mockRejectedValueOnce(new Error('receipt lost'));

    await Promise.all([toast.settings.setEnabled(false), toast.settings.setEnabled(true)]);
    expect(dom.show).toHaveBeenCalledExactlyOnceWith(notice, 2000);
    expect(vi.mocked(bridge.foregroundToastMode).mock.calls.map(([input]) => input.round)).toEqual([1, 1, 2]);
    expect(native.mock.lastCall).toEqual([false]);

    const next = { ...notice, title: 'New text for the same id' };
    await toast.show(next);
    expect(bridge.foregroundToastShow).toHaveBeenLastCalledWith(expect.objectContaining({ sequence: 2, title: next.title }));
    expect(dom.show).toHaveBeenCalledTimes(1);
    handlers.get('foregroundToastAction')?.({ generation: 'host', sequence: 1, id: 'same' });
    expect(action).not.toHaveBeenCalled();
    handlers.get('foregroundToastAction')?.({ generation: 'host', sequence: 2, id: 'same' });
    expect(action).toHaveBeenCalledExactlyOnceWith('same');
  });

  it('quarantines an unknown show until native confirms removal', async () => {
    const { toast, bridge, dom } = harness();
    vi.mocked(bridge.foregroundToastShow).mockRejectedValueOnce(new Error('unknown show'));
    vi.mocked(bridge.foregroundToastCancel).mockRejectedValue(new Error('unknown cancel'));
    await toast.show(notice);
    expect(dom.show).not.toHaveBeenCalled();
    expect(bridge.foregroundToastCancel).toHaveBeenCalledWith({ generation: 'host', sequence: 1, id: 'same' });
  });
});
