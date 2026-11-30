import { readBody, verifySignature } from './auth';
import { Family, MAX_BODY_BYTES } from './family';
import type { ApnsEnv } from './apns';
import type { FcmEnv } from './fcm';

export { Family };

export interface Env extends FcmEnv, ApnsEnv {
  FAMILY: DurableObjectNamespace<Family>;
  /** Requests per client IP (wrangler.jsonc "ratelimits"); absent: no limit. */
  IP_LIMIT?: RateLimit;
  /** Requests per family, from any IP. */
  FAMILY_LIMIT?: RateLimit;
}

const FAMILY_PATH = /^\/v1\/families\/([A-Za-z0-9_-]{16,64})(\/.*)?$/;

/**
 * App versions before 0.11.2 re-registered for pushes in a loop (dozens a second). The same
 * registration from the same phone within this window is turned away here, before it costs
 * a Durable Object request. Per isolate, so best effort; a changed registration goes through.
 */
const REGISTER_WINDOW_MS = 3_000;
const lastRegister = new Map<string, { at: number; body: string }>();

function repeatedRegistration(device: string, sub: string, body: Uint8Array, now: number) {
  if (sub !== 'PUT /device') return false;
  let key: string;
  try {
    // The label is sealed afresh each time; the rest repeats exactly.
    const parsed = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
    delete parsed.label;
    key = JSON.stringify(parsed);
  } catch {
    return false;
  }
  const last = lastRegister.get(device);
  if (last && last.body === key && now - last.at < REGISTER_WINDOW_MS) return true;
  if (lastRegister.size > 10_000) lastRegister.clear();
  lastRegister.set(device, { at: now, body: key });
  return false;
}

/** Whether the limiter lets this key through; true without a limiter (tests, older config). */
async function allowed(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    return (await limiter.limit({ key })).success;
  } catch {
    // A limiter outage must not take sync down.
    return true;
  }
}

function error(code: string, status: number): Response {
  return Response.json({ error: code }, { status });
}

/**
 * Routes each family's requests to its own Durable Object. The relay only ever sees
 * device public keys, timestamps and ciphertext; it cannot read what parents log.
 *
 * Everything that can be turned away cheaply is turned away here, before it costs a Durable
 * Object request: unknown paths, clients over the rate limit, oversized bodies and requests
 * without a valid signature.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health') return Response.json({ ok: true });
    const match = FAMILY_PATH.exec(url.pathname);
    if (!match) return error('not_found', 404);
    const familyId = match[1];

    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    if (!(await allowed(env.IP_LIMIT, ip)) || !(await allowed(env.FAMILY_LIMIT, familyId))) {
      return error('too_many_requests', 429);
    }

    const body = await readBody(request, MAX_BODY_BYTES);
    if (!body) return error('too_large', 413);
    const now = Date.now();
    const deviceId = verifySignature(request.headers, request.method, url, body, now);
    if (!deviceId) return error('bad_signature', 401);

    const sub = match[2] ?? '/';
    const route = `${request.method} ${sub}`;
    if (repeatedRegistration(deviceId, route, body, now)) return error('too_many_requests', 429);

    const stub = env.FAMILY.get(env.FAMILY.idFromName(familyId));
    const reply = await stub.handle({
      route,
      search: url.search,
      deviceId,
      body: body.byteLength > 0 ? new TextDecoder().decode(body) : '',
    });
    return new Response(reply.json, {
      status: reply.status,
      headers: { 'content-type': 'application/json' },
    });
  },
} satisfies ExportedHandler<Env>;
