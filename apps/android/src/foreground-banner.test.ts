import { afterEach, describe, expect, it, vi } from 'vitest';
import { createForegroundBanner, type BannerOpen, type ForegroundBannerBridge } from './foreground-banner';

function deferred<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  const dom = { show: vi.fn(), dismiss: vi.fn() };
  const open = vi.fn();
  let listener: (event: BannerOpen) => void;
  const bridge: ForegroundBannerBridge = {
    addListener: vi.fn(async (_event, callback) => {
      if (_event === 'foregroundBannerOpened') listener = callback as typeof listener;
      return { remove: vi.fn(async () => {}) };
    }),
    foregroundBannerSession: vi.fn(async () => ({ generation: 'page' })),
    foregroundBannerShow: vi.fn(async () => ({ status: 'shown' as const })),
    foregroundBannerAvatar: vi.fn(async () => {}),
    foregroundBannerCancel: vi.fn(async () => ({ status: 'may-have-shown' as const })),
  };
  const banner = createForegroundBanner(bridge, dom, open, () => true);
  return { banner, bridge, dom, open, emit: (sequence: number, id: string) => listener({ generation: 'page', sequence, id }) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('native foreground banner avatars', () => {
  const image = 'blob:https://localhost/test-avatar';

  function stubImage(decode: () => Promise<void>, width = 128, height = 64) {
    const drawImage = vi.fn();
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ drawImage }),
      toDataURL: () => 'data:image/png;base64,cmFzdGVy',
    };
    vi.stubGlobal('location', { origin: 'https://localhost' });
    vi.stubGlobal('Image', class {
      src = '';
      naturalWidth = width;
      naturalHeight = height;
      decode = decode;
    });
    vi.stubGlobal('document', { createElement: vi.fn(() => canvas) });
    return { canvas, drawImage };
  }

  it('rasterizes the same-origin blob through an image when fetch is blocked', async () => {
    vi.useFakeTimers();
    const decode = vi.fn(async () => {});
    const { canvas, drawImage } = stubImage(decode);
    const fetch = vi.fn(async () => { throw new TypeError('blocked by connect-src'); });
    vi.stubGlobal('fetch', fetch);
    const { banner, bridge } = setup();
    await banner.show({ id: 'avatar', title: 'Avatar', icon: { image } });
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(decode).toHaveBeenCalledOnce();
    expect(canvas).toMatchObject({ width: 144, height: 144 });
    expect(drawImage).toHaveBeenCalledOnce();
    expect(bridge.foregroundBannerAvatar).toHaveBeenCalledWith({
      generation: 'page', sequence: 1, id: 'avatar', imageBase64: 'cmFzdGVy',
    });
  });

  it('releases the native pending avatar on a revoked blob', async () => {
    vi.useFakeTimers();
    const decode = vi.fn(async () => { throw new Error('revoked image'); });
    const { drawImage } = stubImage(decode);
    const { banner, bridge } = setup();
    await banner.show({ id: 'revoked', title: 'Revoked', icon: { image } });
    await vi.advanceTimersByTimeAsync(0);
    expect(decode).toHaveBeenCalledOnce();
    expect(drawImage).not.toHaveBeenCalled();
    expect(bridge.foregroundBannerAvatar).toHaveBeenCalledWith({
      generation: 'page', sequence: 1, id: 'revoked', imageBase64: undefined,
    });
  });

  it('releases an oversized decoded image before drawing to the canvas', async () => {
    vi.useFakeTimers();
    const { drawImage } = stubImage(async () => {}, 2049, 64);
    const { banner, bridge } = setup();
    await banner.show({ id: 'oversized', title: 'Oversized', icon: { image } });
    await vi.advanceTimersByTimeAsync(0);
    expect(drawImage).not.toHaveBeenCalled();
    expect(bridge.foregroundBannerAvatar).toHaveBeenCalledWith({
      generation: 'page', sequence: 1, id: 'oversized', imageBase64: undefined,
    });
  });

  it('times out a slow decode without a later avatar retry', async () => {
    vi.useFakeTimers();
    const decode = deferred<void>();
    stubImage(() => decode.promise);
    const { banner, bridge } = setup();
    await banner.show({ id: 'slow', title: 'Slow', icon: { image } });
    await vi.advanceTimersByTimeAsync(999);
    expect(bridge.foregroundBannerAvatar).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    decode.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(bridge.foregroundBannerAvatar).toHaveBeenCalledTimes(1);
    expect(bridge.foregroundBannerAvatar).toHaveBeenCalledWith({
      generation: 'page', sequence: 1, id: 'slow', imageBase64: undefined,
    });
  });
});

describe('native foreground banner ownership', () => {
  it('ignores an older cancellation receipt when a replacement has taken ownership', async () => {
    vi.useFakeTimers();
    const { banner, bridge, dom, open, emit } = setup();
    const receipt = deferred<{ status: 'never-shown' }>();
    vi.mocked(bridge.foregroundBannerShow).mockImplementationOnce(() => new Promise(() => {}));
    vi.mocked(bridge.foregroundBannerCancel).mockImplementationOnce(() => receipt.promise);
    const first = banner.show({ id: 'A', title: 'first' });
    await vi.advanceTimersByTimeAsync(650);
    expect(bridge.foregroundBannerCancel).toHaveBeenCalledWith({ generation: 'page', sequence: 1 });
    await banner.show({ id: 'B', title: 'second' });
    receipt.resolve({ status: 'never-shown' });
    await first;
    expect(dom.show).not.toHaveBeenCalled();
    emit(1, 'A');
    emit(2, 'B');
    emit(2, 'B');
    expect(open.mock.calls).toEqual([['B']]);
  });

  it('only falls back after confirmed non-presentation', async () => {
    vi.useFakeTimers();
    const { banner, bridge, dom } = setup();
    vi.mocked(bridge.foregroundBannerShow).mockImplementation(() => new Promise(() => {}));
    vi.mocked(bridge.foregroundBannerCancel)
      .mockResolvedValueOnce({ status: 'may-have-shown' })
      .mockResolvedValueOnce({ status: 'never-shown' });
    const first = banner.show({ id: 'A', title: 'first' });
    await vi.advanceTimersByTimeAsync(650);
    await first;
    expect(dom.show).not.toHaveBeenCalled();
    const second = banner.show({ id: 'B', title: 'second' });
    await vi.advanceTimersByTimeAsync(650);
    await second;
    expect(dom.show.mock.calls).toEqual([[{ id: 'B', title: 'second' }]]);
  });

  it('keeps the DOM closed on uncertain negotiation, then allows an explicit no-window fallback', async () => {
    const { banner, bridge, dom } = setup();
    vi.mocked(bridge.foregroundBannerSession)
      .mockRejectedValueOnce(new Error('connection state unknown'))
      .mockResolvedValueOnce({ safeFallback: true });
    await banner.show({ id: 'A', title: 'first' });
    expect(dom.show).not.toHaveBeenCalled();
    await banner.show({ id: 'B', title: 'second' });
    expect(dom.show.mock.calls).toEqual([[{ id: 'B', title: 'second' }]]);
    expect(bridge.foregroundBannerShow).not.toHaveBeenCalled();
  });

  it('retries an explicitly rejected registration for the next notice', async () => {
    const { banner, bridge, open, emit, dom } = setup();
    vi.mocked(bridge.addListener).mockRejectedValueOnce(new Error('registration failed'));
    await banner.show({ id: 'A', title: 'first' });
    banner.resume();
    await banner.show({ id: 'B', title: 'second' });
    expect(bridge.addListener).toHaveBeenCalledTimes(2);
    expect(bridge.foregroundBannerShow).toHaveBeenCalledTimes(1);
    expect(bridge.foregroundBannerShow).toHaveBeenCalledWith(expect.objectContaining({ id: 'B' }));
    expect(dom.show).not.toHaveBeenCalled();
    emit(2, 'B');
    emit(2, 'B');
    expect(open.mock.calls).toEqual([['B']]);
  });

  it('does not start a duplicate registration while the first one is pending', async () => {
    vi.useFakeTimers();
    const { banner, bridge } = setup();
    const registered = deferred<{ remove(): Promise<void> }>();
    vi.mocked(bridge.addListener).mockImplementationOnce(() => registered.promise);
    const first = banner.show({ id: 'A', title: 'first' });
    await vi.advanceTimersByTimeAsync(500);
    await first;
    banner.resume();
    const second = banner.show({ id: 'B', title: 'second' });
    registered.resolve({ remove: async () => {} });
    await second;
    expect(bridge.addListener).toHaveBeenCalledTimes(1);
    expect(bridge.foregroundBannerShow).toHaveBeenCalledTimes(1);
  });

  it('invalidates in-flight receipts when its page is destroyed', async () => {
    const { banner, bridge, dom, open, emit } = setup();
    await banner.show({ id: 'A', title: 'first' });
    banner.dispose();
    emit(1, 'A');
    await banner.show({ id: 'B', title: 'second' });
    expect(open).not.toHaveBeenCalled();
    expect(dom.show).not.toHaveBeenCalled();
    expect(bridge.foregroundBannerShow).toHaveBeenCalledTimes(1);
    expect(bridge.foregroundBannerCancel).toHaveBeenCalledWith({ generation: 'page', sequence: 2 });
  });
});
