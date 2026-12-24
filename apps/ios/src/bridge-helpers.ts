import type { PluginListenerHandle } from "@capacitor/core";

/** Subscribes to a Capacitor plugin event and returns a synchronous unsubscribe function. */
export async function subscribeBridgeEvent<Event>(
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>,
  handler: (event: Event) => void,
): Promise<() => void> {
  const listener = await listen(handler);
  return () => {
    void listener.remove();
  };
}

/** Factory for keyed JSON-synced native surfaces (`chatList`, `mePage`, `channelHeader`). */
export function createKeyedJsonSurface<State, Event>(hooks: {
  sync: (input: { json: string }) => Promise<void>;
  remove: (input: { key: string }) => Promise<void>;
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>;
}) {
  return {
    sync: (state: State) => hooks.sync({ json: JSON.stringify(state) }),
    remove: (key: string) => hooks.remove({ key }),
    subscribe: (handler: (event: Event) => void) => subscribeBridgeEvent(hooks.listen, handler),
  };
}

/** Factory for JSON-serialized native SwiftUI modal sheets (`createSheet`, `modalSheet`, `projectSettingsSheet`). */
export function createJsonSheet<State, Event>(hooks: {
  show: (input: { json: string }) => Promise<void>;
  hide: () => Promise<void>;
  listen: (handler: (event: Event) => void) => Promise<PluginListenerHandle>;
}) {
  return {
    show: (state: State) => hooks.show({ json: JSON.stringify(state) }),
    hide: () => hooks.hide(),
    subscribe: (handler: (event: Event) => void) => subscribeBridgeEvent(hooks.listen, handler),
  };
}

type Uint8ArrayWithFromBase64 = Uint8ArrayConstructor & {
  fromBase64?: (base64: string) => Uint8Array<ArrayBuffer>;
};

export function decodeBase64Bytes(base64: string): Uint8Array<ArrayBuffer> {
  if (base64.length === 0) {
    return new Uint8Array(0);
  }
  const fromBase64 = (Uint8Array as Uint8ArrayWithFromBase64).fromBase64;
  if (typeof fromBase64 === "function") {
    return fromBase64(base64);
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
