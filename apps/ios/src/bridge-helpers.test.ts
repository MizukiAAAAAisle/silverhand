import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeBase64Bytes } from "./bridge-helpers";

type Uint8ArrayWithFromBase64 = Uint8ArrayConstructor & {
  fromBase64?: (base64: string) => Uint8Array<ArrayBuffer>;
};

describe("decodeBase64Bytes", () => {
  const originalDescriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");

  afterEach(() => {
    if (originalDescriptor) {
      Object.defineProperty(Uint8Array, "fromBase64", originalDescriptor);
    } else {
      delete (Uint8Array as Uint8ArrayWithFromBase64).fromBase64;
    }
    vi.restoreAllMocks();
  });

  it("decodes empty, ASCII, and full 0x00..0xff binary payloads via the loop fallback", () => {
    Object.defineProperty(Uint8Array, "fromBase64", {
      value: undefined,
      configurable: true,
      writable: true,
    });

    expect(Array.from(decodeBase64Bytes(""))).toEqual([]);
    expect(Array.from(decodeBase64Bytes("SGVsbG8="))).toEqual([72, 101, 108, 108, 111]);

    const expected = new Uint8Array(256);
    for (let i = 0; i < 256; i += 1) expected[i] = i;
    const b64 = Buffer.from(expected).toString("base64");
    const decoded = decodeBase64Bytes(b64);
    expect(decoded).toBeInstanceOf(Uint8Array);
    expect(decoded.buffer).toBeInstanceOf(ArrayBuffer);
    expect(Array.from(decoded)).toEqual(Array.from(expected));
  });

  it("delegates to Uint8Array.fromBase64 when available", () => {
    const spy = vi.fn((input: string) => new Uint8Array(Buffer.from(input, "base64")));
    Object.defineProperty(Uint8Array, "fromBase64", {
      value: spy,
      configurable: true,
      writable: true,
    });

    const decoded = decodeBase64Bytes("AP+A");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("AP+A");
    expect(Array.from(decoded)).toEqual([0, 255, 128]);
  });
});
