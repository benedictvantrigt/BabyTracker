import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { base64urlnopad } from '@scure/base';

/** Requests older or newer than this are rejected (clock skew + replay window). */
export const MAX_CLOCK_SKEW_MS = 10 * 60_000;

export const HEADER_DEVICE = 'x-bt-device';
export const HEADER_TIME = 'x-bt-time';
export const HEADER_SIGNATURE = 'x-bt-sig';

/**
 * What a device signs: method, path with query, timestamp and body hash, one per line.
 * Must match the app's RelayClient.
 */
export function signingMessage(method: string, pathAndQuery: string, time: string, body: Uint8Array) {
  return new TextEncoder().encode(
    `${method.toUpperCase()}\n${pathAndQuery}\n${time}\n${bytesToHex(sha256(body))}`,
  );
}

/**
 * Verifies a request's signature over its already read body. Returns the device id, or null
 * when the signature is missing, stale or invalid.
 */
export function verifySignature(
  headers: Headers,
  method: string,
  url: URL,
  body: Uint8Array,
  now: number,
): string | null {
  const deviceId = headers.get(HEADER_DEVICE);
  const time = headers.get(HEADER_TIME);
  const signature = headers.get(HEADER_SIGNATURE);
  if (!deviceId || !time || !signature) return null;
  const ts = Number(time);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > MAX_CLOCK_SKEW_MS) return null;

  let publicKey: Uint8Array;
  let sig: Uint8Array;
  try {
    publicKey = base64urlnopad.decode(deviceId);
    sig = base64urlnopad.decode(signature);
  } catch {
    return null;
  }
  if (publicKey.length !== 32 || sig.length !== 64) return null;

  const message = signingMessage(method, url.pathname + url.search, time, body);
  try {
    if (!ed25519.verify(sig, message, publicKey)) return null;
  } catch {
    return null;
  }
  return deviceId;
}

/**
 * Reads the body, but no more than `max` bytes: null when it is larger. The content-length
 * header can be left out or lie, so the stream is counted as it comes in.
 */
export async function readBody(request: Request, max: number): Promise<Uint8Array | null> {
  if (Number(request.headers.get('content-length') ?? 0) > max) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.byteLength;
  }
  return body;
}

export function sha256Hex(data: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(data)));
}
