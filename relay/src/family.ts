import { DurableObject } from 'cloudflare:workers';

import { sha256Hex } from './auth';
import {
  APNS_PREFIX,
  apnsConfigured,
  parseLiveStart,
  sendApns,
  sendActivityStarts,
  sendLiveStarts,
  type ApnsEnv,
  type LiveStart,
} from './apns';
import { fcmConfigured, sendPushes, type FcmEnv, type PushMessage, type SendResult } from './fcm';
import { REGISTRY_NAME, type Registry } from './registry';
import { morningStillCurrent, parseMornings } from './morning';
import { parseReminderFilter, wantsReminder } from './reminder-filter';

export interface RegistryEnv {
  REGISTRY: DurableObjectNamespace<Registry>;
  /** How many families the relay takes (wrangler.jsonc "vars"); unset: no cap. */
  MAX_FAMILIES?: string;
}

type PushEnv = FcmEnv & ApnsEnv & RegistryEnv;

/** The family cap from MAX_FAMILIES; Infinity when unset or not a number. */
export function maxFamilies(env: RegistryEnv): number {
  const max = Number(env.MAX_FAMILIES);
  return env.MAX_FAMILIES && Number.isFinite(max) && max >= 0 ? max : Infinity;
}

/** Whether the relay can push to this token: APNs for iPhones, FCM otherwise. */
function canPush(env: PushEnv, token: string | null): boolean {
  if (!token) return false;
  return token.startsWith(APNS_PREFIX) ? apnsConfigured(env) : fcmConfigured(env);
}

/** Invites are single use and short lived; the code also carries the family key. */
const INVITE_TTL_MS = 15 * 60_000;
export const MAX_BODY_BYTES = 1024 * 1024;
const MAX_CHANGE_BYTES = 32 * 1024;
const MAX_CHANGES_PER_PUSH = 200;
const MAX_PULL = 500;
/** Rough abuse guard: a busy family logs a few thousand changes a month. */
const MAX_CHANGES_STORED = 500_000;
/**
 * Also in bytes: 500,000 changes of 32 KB each would be 16 GB. A family's snapshot of years of
 * logs is a few tens of MB, so this leaves plenty of room.
 */
const MAX_STORED_BYTES = 128 * 1024 * 1024;
const MAX_REMINDERS = 10;
const MAX_REMINDER_BYTES = 4 * 1024;
/** Reminders further out than this are refused; the phones refresh them on every change. */
const MAX_REMINDER_AHEAD_MS = 2 * 24 * 60 * 60_000;
/** A reminder delivered later than this after its time is dropped by FCM. */
const REMINDER_TTL_SECONDS = 30 * 60;
const SYNC_NUDGE_TTL_SECONDS = 60 * 60;
/** A family none of whose phones contacted the relay for this long is deleted (#59). */
export const FAMILY_TTL_MS = 365 * 24 * 60 * 60_000;
/**
 * A family whose phones never came back after creating or joining it is deleted sooner. The
 * app syncs right after creating a family, so only a script that creates families and leaves
 * them is affected.
 */
export const UNUSED_FAMILY_TTL_MS = 7 * 24 * 60 * 60_000;
/** How stale "last synced" may get before a request writes it again. */
const LAST_SEEN_STEP_MS = 5 * 60_000;
/** A phone that did not contact the relay for this long loses its push token (#59). */
export const PUSH_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000;
/** Sealed per-device data: device labels and wrapped family keys. */
const MAX_SEALED_BYTES = 1024;
/**
 * Every phone that pulls a change publishes the family's reminders for the same log. A set
 * for the log already stored within this window is taken as stored: it was computed from
 * the same entries, so only its sealing differs.
 */
const SAME_BASIS_WINDOW_MS = 10 * 60_000;
/** Bound parameters per SQL statement (Durable Objects allow 100). */
const MAX_SQL_PARAMS = 100;

type Json = Record<string, unknown>;

/** A request the Worker has already checked: within size limits and validly signed. */
export interface VerifiedRequest {
  /** Method and path within the family, such as `POST /changes`. */
  route: string;
  /** The query string, with its `?`; empty for none. */
  search: string;
  /** The signing device: its base64url Ed25519 public key. */
  deviceId: string;
  /** The request body as text; empty for none. */
  body: string;
}

/** What a route answers: a JSON body and its HTTP status. */
export interface Reply {
  status: number;
  body: Json;
}

function json(body: Json, status = 200): Reply {
  return { status, body };
}

function error(code: string, status: number): Reply {
  return json({ error: code }, status);
}

/**
 * One family: its devices, pending invites, the encrypted change log and the family's
 * pending reminders. Each device pulls everything after its last seq; changes every
 * device has received are deleted (a phone that invites someone uploads a snapshot, and
 * nothing is deleted while an invite is open). Reminders fire from a Durable Object
 * alarm as push messages.
 *
 * The family key has an epoch. Removing a phone starts a new epoch: the remover sends the
 * new key wrapped for each remaining device (the relay cannot unwrap it), the old log is
 * dropped and the remover uploads a snapshot sealed with the new key.
 */
export class Family extends DurableObject<PushEnv> {
  private sql = this.ctx.storage.sql;
  /** The reminder set this instance stored last; in memory only, so it costs no writes. */
  private storedReminders: { basis: number; at: number } | null = null;
  /** Whether this family is on the Registry's list; cached from meta `registered`. */
  private registered = false;

  constructor(ctx: DurableObjectState, env: PushEnv) {
    super(ctx, env);
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        revoked_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS invites (
        hash TEXT PRIMARY KEY,
        created_by TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS changes (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        device TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS reminders (
        tag TEXT PRIMARY KEY,
        fire_at INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mornings (
        device TEXT NOT NULL,
        at INTEGER NOT NULL,
        until INTEGER NOT NULL,
        props TEXT NOT NULL,
        PRIMARY KEY (device, at)
      );
      CREATE TABLE IF NOT EXISTS key_wraps (
        device TEXT PRIMARY KEY,
        epoch INTEGER NOT NULL,
        from_device TEXT NOT NULL,
        body TEXT NOT NULL
      );
    `);
    const columns = this.sql.exec('PRAGMA table_info(devices)').toArray().map((c) => c.name);
    if (!columns.includes('push_token')) {
      this.sql.exec('ALTER TABLE devices ADD COLUMN push_token TEXT');
      this.sql.exec('ALTER TABLE devices ADD COLUMN reminders INTEGER NOT NULL DEFAULT 1');
    }
    if (!columns.includes('acked_seq')) {
      this.sql.exec('ALTER TABLE devices ADD COLUMN acked_seq INTEGER NOT NULL DEFAULT 0');
      this.sql.exec('ALTER TABLE devices ADD COLUMN last_seen_at INTEGER');
      this.sql.exec('ALTER TABLE devices ADD COLUMN label TEXT');
      this.sql.exec('ALTER TABLE changes ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0');
    }
    if (!columns.includes('live_start_token')) {
      // iPhone push-to-start token for Live Activities (#98), hex; NULL: none.
      this.sql.exec('ALTER TABLE devices ADD COLUMN live_start_token TEXT');
    }
    if (!columns.includes('reminder_filter')) {
      // Which reminders the phone wants (kinds, duty days); NULL: all of them.
      this.sql.exec('ALTER TABLE devices ADD COLUMN reminder_filter TEXT');
    }
  }

  /**
   * Called by the Worker (index.ts) over RPC, after it checked the signature and size. Only
   * the Worker can reach a Durable Object, so the request is not verified again here.
   */
  async handle(request: VerifiedRequest): Promise<{ status: number; json: string }> {
    const reply = await this.dispatch(request);
    return { status: reply.status, json: JSON.stringify(reply.body) };
  }

  private async dispatch(request: VerifiedRequest): Promise<Reply> {
    const now = Date.now();
    const { route, deviceId } = request;
    const url = new URL(`https://relay${request.search}`);
    let body: Json = {};
    if (request.body.length > 0) {
      try {
        const parsed: unknown = JSON.parse(request.body);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          return error('bad_json', 400);
        }
        body = parsed as Json;
      } catch {
        return error('bad_json', 400);
      }
    }

    // Routes open to a device that is not (yet) a member.
    if (route === 'POST /') return this.create(deviceId, now);
    if (route === 'POST /join') return this.join(deviceId, body, now);

    if (!this.isMember(deviceId)) return error('not_a_member', 403);
    await this.ensureRegistered();
    // Rows written are the relay's scarcest quota: store "last synced" at most every few
    // minutes. A pull stores it together with how far the phone got, in the same row write.
    if (route !== 'GET /changes') {
      this.sql.exec(
        'UPDATE devices SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at <= ?)',
        now,
        deviceId,
        now - LAST_SEEN_STEP_MS,
      );
    }
    // Families from before #59 have no alarm yet; one is needed to clean up after them.
    if ((await this.ctx.storage.getAlarm()) === null) await this.scheduleAlarm();
    if (route === 'POST /invites') return this.createInvite(deviceId, body, now);
    if (route === 'POST /changes') return this.push(deviceId, body, now);
    if (route === 'GET /changes') return this.pull(deviceId, url, now);
    if (route === 'GET /key') return this.key(deviceId);
    if (route === 'POST /rotate') return this.rotate(deviceId, body, now);
    if (route === 'DELETE /') return this.deleteFamily();
    if (route === 'GET /devices') return this.listDevices();
    if (route === 'PUT /device') return this.updateDevice(deviceId, body);
    if (route === 'PUT /reminders') return this.setReminders(body, now);
    if (route === 'PUT /mornings') return this.setMornings(deviceId, body, now);
    const revoke = /^DELETE \/devices\/([A-Za-z0-9_-]+)$/.exec(route);
    if (revoke) {
      // A phone can only leave by itself; removing another phone rotates the key.
      if (revoke[1] !== deviceId) return error('use_rotate', 403);
      return this.revoke(revoke[1], now);
    }
    return error('not_found', 404);
  }

  private registry() {
    return this.env.REGISTRY.get(this.env.REGISTRY.idFromName(REGISTRY_NAME));
  }

  /** Puts a family from before the Registry on its list, once. */
  private async ensureRegistered(): Promise<void> {
    if (this.registered) return;
    if (this.getMeta('registered') === 1) {
      this.registered = true;
      return;
    }
    await this.registry().register(this.ctx.id.toString());
    this.markRegistered();
  }

  private markRegistered(): void {
    this.setMeta('registered', 1);
    this.registered = true;
  }

  private isMember(deviceId: string): boolean {
    return (
      this.sql
        .exec('SELECT 1 FROM devices WHERE id = ? AND revoked_at IS NULL', deviceId)
        .toArray().length > 0
    );
  }

  private async create(deviceId: string, now: number): Promise<Reply> {
    const exists = () => (this.sql.exec('SELECT COUNT(*) AS n FROM devices').one().n as number) > 0;
    if (exists()) return error('family_exists', 409);
    const max = maxFamilies(this.env);
    if (max !== Infinity && !(await this.registry().reserve(this.ctx.id.toString(), max))) {
      return error('family_limit', 503);
    }
    // Another create may have run while the Registry answered.
    if (exists()) return error('family_exists', 409);
    this.sql.exec('INSERT INTO devices (id, created_at) VALUES (?, ?)', deviceId, now);
    if (max !== Infinity) this.markRegistered();
    // Without an alarm, a family nobody uses after creating it would never be deleted.
    await this.scheduleAlarm();
    return json({ ok: true }, 201);
  }

  private createInvite(deviceId: string, body: Json, now: number): Reply {
    const hash = body.hash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return error('bad_invite', 400);
    this.sql.exec('DELETE FROM invites WHERE expires_at < ?', now);
    this.sql.exec(
      'INSERT OR REPLACE INTO invites (hash, created_by, expires_at) VALUES (?, ?, ?)',
      hash,
      deviceId,
      now + INVITE_TTL_MS,
    );
    return json({ expiresAt: now + INVITE_TTL_MS }, 201);
  }

  private join(deviceId: string, body: Json, now: number): Reply {
    if (this.isMember(deviceId)) return json({ ok: true });
    const invite = body.invite;
    if (typeof invite !== 'string' || invite.length < 16) return error('bad_invite', 400);
    const hash = sha256Hex(invite);
    const row = this.sql
      .exec('SELECT expires_at, used_at FROM invites WHERE hash = ?', hash)
      .toArray()[0];
    if (!row || row.used_at !== null || (row.expires_at as number) < now) {
      return error('invite_invalid', 403);
    }
    this.sql.exec('UPDATE invites SET used_at = ? WHERE hash = ?', now, hash);
    this.sql.exec(
      'INSERT INTO devices (id, created_at) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET revoked_at = NULL, acked_seq = 0',
      deviceId,
      now,
    );
    return json({ ok: true }, 201);
  }

  private push(deviceId: string, body: Json, now: number): Reply {
    const changes = body.changes;
    if (!Array.isArray(changes) || changes.length === 0 || changes.length > MAX_CHANGES_PER_PUSH) {
      return error('bad_changes', 400);
    }
    for (const c of changes) {
      if (typeof c !== 'string' || c.length === 0 || c.length > MAX_CHANGE_BYTES) {
        return error('bad_changes', 400);
      }
    }
    // Changes sealed with an older family key are refused; the phone fetches the new key.
    const epoch = this.epoch();
    if ((typeof body.epoch === 'number' ? body.epoch : 0) !== epoch) {
      return json({ error: 'stale_key', epoch }, 409);
    }
    const stored = this.sql
      .exec('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(body)), 0) AS bytes FROM changes')
      .one();
    // Sealed changes are base64 text, so characters are bytes.
    const adding = (changes as string[]).reduce((sum, c) => sum + c.length, 0);
    if (
      (stored.n as number) + changes.length > MAX_CHANGES_STORED ||
      (stored.bytes as number) + adding > MAX_STORED_BYTES
    ) {
      return error('quota_exceeded', 507);
    }
    // Several rows per statement: AUTOINCREMENT writes its counter once per statement.
    const perStatement = Math.floor(MAX_SQL_PARAMS / 4);
    for (let i = 0; i < changes.length; i += perStatement) {
      const chunk = (changes as string[]).slice(i, i + perStatement);
      this.sql.exec(
        `INSERT INTO changes (device, body, created_at, epoch) VALUES ${chunk.map(() => '(?, ?, ?, ?)').join(', ')}`,
        ...chunk.flatMap((c) => [deviceId, c, now, epoch]),
      );
    }
    const lastSeq = this.maxSeq();
    // Wake the other phones so they pull. High priority only when the sender says the
    // change shows or clears a notification there (a running timer); Android throttles
    // high-priority messages that show nothing.
    const nudge = body.nudge === 'high' ? 'HIGH' : body.nudge === 'none' ? null : 'NORMAL';
    if (nudge) this.ctx.waitUntil(this.nudge(deviceId, nudge));
    // A timer just started there: show it on the partner iPhones' lock screens (#98).
    const liveStart = parseLiveStart(body.liveStart, now);
    if (liveStart) this.ctx.waitUntil(this.liveStarts(deviceId, liveStart));
    return json({ lastSeq });
  }

  /**
   * Changes after `after`. Pulling from `after` also tells the relay this device has
   * everything up to it, so changes all devices have can be deleted.
   */
  private pull(deviceId: string, url: URL, now: number): Reply {
    const after = Math.max(0, Number(url.searchParams.get('after') ?? 0) || 0);
    const limit = Math.min(MAX_PULL, Math.max(1, Number(url.searchParams.get('limit') ?? MAX_PULL) || MAX_PULL));
    const acked = Math.min(after, this.maxSeq());
    // One row write for both: how far the phone got, and "last synced" whenever the row is
    // written anyway (otherwise at most every LAST_SEEN_STEP_MS).
    this.sql.exec(
      `UPDATE devices SET acked_seq = MAX(acked_seq, ?), last_seen_at = ?
       WHERE id = ? AND (acked_seq < ? OR last_seen_at IS NULL OR last_seen_at <= ?)`,
      acked,
      now,
      deviceId,
      acked,
      now - LAST_SEEN_STEP_MS,
    );
    this.compact(now);
    const rows = this.sql
      .exec(
        'SELECT seq, device, body FROM changes WHERE seq > ? ORDER BY seq LIMIT ?',
        after,
        limit + 1,
      )
      .toArray();
    const more = rows.length > limit;
    return json({ changes: rows.slice(0, limit), more, epoch: this.epoch() });
  }

  /** Deletes changes every device has received, unless an invite is open. */
  private compact(now: number): void {
    const open = this.sql
      .exec('SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND expires_at >= ?', now)
      .one().n as number;
    if (open > 0) return;
    const floor = this.sql
      .exec('SELECT MIN(acked_seq) AS f FROM devices WHERE revoked_at IS NULL')
      .one().f as number | null;
    if (floor) this.sql.exec('DELETE FROM changes WHERE seq <= ?', floor);
  }

  /**
   * The highest seq ever stored. Compaction deletes the rows, so it comes from SQLite's
   * AUTOINCREMENT counter, which needs no write of its own. Families from before kept it
   * in meta (`last_seq`, no longer written); the larger one wins.
   */
  private maxSeq(): number {
    const counter = this.sql
      .exec("SELECT seq FROM sqlite_sequence WHERE name = 'changes'")
      .toArray()[0]?.seq as number | undefined;
    return Math.max(counter ?? 0, this.getMeta('last_seq') ?? 0);
  }

  private epoch(): number {
    return this.getMeta('key_epoch') ?? 0;
  }

  private getMeta(key: string): number | null {
    const row = this.sql.exec('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return (row?.value as number | undefined) ?? null;
  }

  private setMeta(key: string, value: number): void {
    this.sql.exec(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      value,
    );
  }

  /** The current family key, wrapped for this device by the phone that last rotated it. */
  private key(deviceId: string): Reply {
    const wrap = this.sql
      .exec('SELECT epoch, from_device, body FROM key_wraps WHERE device = ?', deviceId)
      .toArray()[0];
    return json({
      epoch: this.epoch(),
      wrap: wrap ? { epoch: wrap.epoch, from: wrap.from_device, body: wrap.body } : null,
    });
  }

  /**
   * Removes devices and starts a new key epoch. The sender must have pulled the whole log
   * (`basis`), because the log is dropped; it then uploads a snapshot with the new key.
   * Every remaining device, the sender included, needs a wrapped key.
   */
  private async rotate(deviceId: string, body: Json, now: number): Promise<Reply> {
    const { epoch, basis, remove, wraps, labels } = body as {
      epoch: unknown;
      basis: unknown;
      remove: unknown;
      wraps: unknown;
      labels: unknown;
    };
    const current = this.epoch();
    if (epoch !== current + 1) return json({ error: 'stale_key', epoch: current }, 409);
    if (typeof basis !== 'number' || basis < this.maxSeq()) return error('not_up_to_date', 409);
    if (!Array.isArray(remove) || !remove.every((d) => typeof d === 'string')) {
      return error('bad_rotate', 400);
    }
    if (remove.includes(deviceId)) return error('bad_rotate', 400);
    const isSealed = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= MAX_SEALED_BYTES;
    if (!wraps || typeof wraps !== 'object') return error('bad_rotate', 400);
    const wrapMap = wraps as Record<string, unknown>;
    const labelMap = (labels && typeof labels === 'object' ? labels : {}) as Record<string, unknown>;
    const active = this.sql
      .exec('SELECT id FROM devices WHERE revoked_at IS NULL')
      .toArray()
      .map((r) => r.id as string);
    const remaining = active.filter((id) => !remove.includes(id));
    if (!remaining.every((id) => isSealed(wrapMap[id]))) return error('missing_wraps', 400);

    for (const id of remove) {
      this.sql.exec(
        'UPDATE devices SET revoked_at = ?, push_token = NULL, live_start_token = NULL, label = NULL WHERE id = ? AND revoked_at IS NULL',
        now,
        id,
      );
      this.sql.exec('DELETE FROM mornings WHERE device = ?', id);
    }
    this.sql.exec('DELETE FROM key_wraps');
    for (const id of remaining) {
      this.sql.exec(
        'INSERT INTO key_wraps (device, epoch, from_device, body) VALUES (?, ?, ?, ?)',
        id,
        epoch,
        deviceId,
        wrapMap[id] as string,
      );
      // Labels were sealed with the old key; the remover reseals the ones it could read.
      const label = labelMap[id];
      this.sql.exec('UPDATE devices SET label = ? WHERE id = ?', isSealed(label) ? label : null, id);
    }
    this.setMeta('key_epoch', epoch);
    // Everything sealed with the old key goes: the log, open invites (they carry the old
    // key) and pending reminders.
    this.sql.exec('DELETE FROM changes');
    this.sql.exec('DELETE FROM invites');
    this.sql.exec('DELETE FROM reminders');
    this.storedReminders = null;
    this.sql.exec('UPDATE devices SET acked_seq = 0');
    await this.scheduleAlarm();
    return json({ epoch });
  }

  /** Deletes the family from the relay: devices, log, invites and reminders. */
  private async deleteFamily(): Promise<Reply> {
    await this.wipe();
    return json({ ok: true });
  }

  private async wipe(): Promise<void> {
    for (const table of ['devices', 'invites', 'changes', 'reminders', 'mornings', 'meta', 'key_wraps']) {
      this.sql.exec(`DELETE FROM ${table}`);
    }
    this.storedReminders = null;
    await this.ctx.storage.deleteAlarm();
    // Frees the family's place under the cap. Always: after a restart `registered` is only
    // known from meta, which is gone by now, and releasing an unlisted family does nothing.
    this.registered = false;
    await this.registry().release(this.ctx.id.toString());
  }

  /** When a phone of this family last contacted the relay (or joined); null for no family. */
  private lastActivity(): number | null {
    return this.sql
      .exec(
        'SELECT MAX(COALESCE(last_seen_at, created_at)) AS t FROM devices WHERE revoked_at IS NULL',
      )
      .one().t as number | null;
  }

  /**
   * When the family was last joined, if none of its phones has contacted the relay since
   * creating or joining it; null when one has, or for no family.
   */
  private unusedSince(): number | null {
    const row = this.sql
      .exec(
        `SELECT MAX(created_at) AS t, COUNT(last_seen_at) AS seen FROM devices
         WHERE revoked_at IS NULL`,
      )
      .one();
    return (row.seen as number) > 0 ? null : (row.t as number | null);
  }

  /**
   * Retention (#59): deletes the family when none of its phones contacted the relay for
   * FAMILY_TTL_MS, and drops the push token of a phone silent for PUSH_TOKEN_TTL_MS.
   * Returns false when the family is gone.
   */
  private expire(now: number): boolean {
    const last = this.lastActivity();
    if (last !== null && now - last >= FAMILY_TTL_MS) return false;
    const unused = this.unusedSince();
    if (unused !== null && now - unused >= UNUSED_FAMILY_TTL_MS) return false;
    this.sql.exec(
      `UPDATE devices SET push_token = NULL, live_start_token = NULL
       WHERE (push_token IS NOT NULL OR live_start_token IS NOT NULL)
         AND COALESCE(last_seen_at, created_at) <= ?`,
      now - PUSH_TOKEN_TTL_MS,
    );
    return true;
  }

  private listDevices(): Reply {
    const devices = this.sql
      .exec(
        `SELECT id, created_at AS createdAt, last_seen_at AS lastSeenAt, label
         FROM devices WHERE revoked_at IS NULL ORDER BY created_at`,
      )
      .toArray();
    return json({ devices });
  }

  private revoke(id: string, now: number): Reply {
    this.sql.exec(
      'UPDATE devices SET revoked_at = ?, push_token = NULL, live_start_token = NULL, label = NULL WHERE id = ? AND revoked_at IS NULL',
      now,
      id,
    );
    this.sql.exec('DELETE FROM mornings WHERE device = ?', id);
    return json({ ok: true });
  }

  private updateDevice(deviceId: string, body: Json): Reply {
    const token = body.pushToken;
    if (token !== null && (typeof token !== 'string' || token.length > 4096)) {
      return error('bad_token', 400);
    }
    const label = body.label;
    if (
      label !== undefined &&
      label !== null &&
      (typeof label !== 'string' || label.length > MAX_SEALED_BYTES)
    ) {
      return error('bad_label', 400);
    }
    const startToken = body.liveStartToken;
    if (
      startToken !== undefined &&
      startToken !== null &&
      (typeof startToken !== 'string' || !/^[0-9a-fA-F]{32,200}$/.test(startToken))
    ) {
      return error('bad_token', 400);
    }
    const reminders = body.reminders !== false;
    const filter = parseReminderFilter(body.reminderFilter);
    // A token belongs to one app install; drop it from any other device row.
    if (token) {
      this.sql.exec(
        'UPDATE devices SET push_token = NULL WHERE push_token = ? AND id != ?',
        token,
        deviceId,
      );
    }
    // Only when something changed: a registration repeats on every app start.
    const filterJson = filter ? JSON.stringify(filter) : null;
    const current = this.sql
      .exec('SELECT label FROM devices WHERE id = ?', deviceId)
      .toArray()[0];
    const changed = this.sql.exec(
      `UPDATE devices SET push_token = ?, reminders = ?, reminder_filter = ?
       WHERE id = ? AND (push_token IS NOT ? OR reminders != ? OR reminder_filter IS NOT ?)`,
      token,
      reminders ? 1 : 0,
      filterJson,
      deviceId,
      token,
      reminders ? 1 : 0,
      filterJson,
    ).rowsWritten > 0;
    // Left out: unchanged (an Android phone, or an app from before #98). Written only on a change.
    if (startToken !== undefined) {
      this.sql.exec(
        'UPDATE devices SET live_start_token = ? WHERE id = ? AND live_start_token IS NOT ?',
        startToken,
        deviceId,
        startToken,
      );
    }
    // A label is sealed afresh on every registration, so it always differs: store it along
    // with a real change, or when the phone has none yet.
    const hasLabel = current?.label !== null && current?.label !== undefined;
    if (label !== undefined && (label === null ? hasLabel : changed || !hasLabel)) {
      this.sql.exec('UPDATE devices SET label = ? WHERE id = ?', label, deviceId);
    }
    return json({ ok: true, push: token ? canPush(this.env, token) : fcmConfigured(this.env) });
  }

  /**
   * Replaces the family's pending reminders. `basis` is the change-log seq the phone had
   * applied when it computed them; a set based on an older log is ignored.
   */
  private async setReminders(body: Json, now: number): Promise<Reply> {
    const basis = body.basis;
    const list = body.reminders;
    if (typeof basis !== 'number' || !Array.isArray(list) || list.length > MAX_REMINDERS) {
      return error('bad_reminders', 400);
    }
    const reminders: { tag: string; fireAt: number; body: string }[] = [];
    for (const r of list as Json[]) {
      if (
        typeof r.tag !== 'string' ||
        !/^[a-z0-9_-]{1,32}$/.test(r.tag) ||
        typeof r.fireAt !== 'number' ||
        r.fireAt > now + MAX_REMINDER_AHEAD_MS ||
        typeof r.body !== 'string' ||
        r.body.length > MAX_REMINDER_BYTES
      ) {
        return error('bad_reminders', 400);
      }
      if (r.fireAt > now) reminders.push({ tag: r.tag, fireAt: r.fireAt, body: r.body });
    }
    const currentBasis = this.getMeta('reminder_basis') ?? -1;
    if (basis < currentBasis) return json({ applied: false });
    // The other phones publish the same set after pulling the change: keep the stored one.
    const stored = this.storedReminders;
    if (
      stored &&
      stored.basis === basis &&
      basis === currentBasis &&
      now - stored.at < SAME_BASIS_WINDOW_MS
    ) {
      return json({ applied: true });
    }

    // Rewrite only what differs: a delete plus an insert costs twice an update.
    const tags = reminders.map((r) => r.tag);
    if (tags.length === 0) this.sql.exec('DELETE FROM reminders');
    else {
      this.sql.exec(
        `DELETE FROM reminders WHERE tag NOT IN (${tags.map(() => '?').join(', ')})`,
        ...tags,
      );
    }
    for (const r of reminders) {
      this.sql.exec(
        `INSERT INTO reminders (tag, fire_at, body) VALUES (?, ?, ?)
         ON CONFLICT(tag) DO UPDATE SET fire_at = excluded.fire_at, body = excluded.body`,
        r.tag,
        r.fireAt,
        r.body,
      );
    }
    if (basis !== currentBasis) this.setMeta('reminder_basis', basis);
    this.storedReminders = { basis, at: now };
    await this.scheduleAlarm();
    return json({ applied: true });
  }

  /**
   * Replaces this phone's morning awake timers (#108): the relay starts each as a Live
   * Activity at its day start (morning.ts). Only rows that differ are written.
   */
  private async setMornings(deviceId: string, body: Json, now: number): Promise<Reply> {
    const mornings = parseMornings(body.mornings, now);
    if (!mornings) return error('bad_mornings', 400);
    const stored = this.sql
      .exec('SELECT at, until, props FROM mornings WHERE device = ?', deviceId)
      .toArray()
      .map((r) => ({ at: r.at as number, until: r.until as number, props: r.props as string }));
    const key = (m: { at: number; until: number; props: string }) => `${m.at}|${m.until}|${m.props}`;
    const wanted = new Set(mornings.map(key));
    const have = new Set(stored.map(key));
    for (const m of stored) {
      if (!wanted.has(key(m))) {
        this.sql.exec('DELETE FROM mornings WHERE device = ? AND at = ?', deviceId, m.at);
      }
    }
    for (const m of mornings) {
      if (have.has(key(m))) continue;
      this.sql.exec(
        `INSERT INTO mornings (device, at, until, props) VALUES (?, ?, ?, ?)
         ON CONFLICT(device, at) DO UPDATE SET until = excluded.until, props = excluded.props`,
        deviceId,
        m.at,
        m.until,
        m.props,
      );
    }
    await this.scheduleAlarm();
    return json({ ok: true });
  }

  /** The alarm fires for the next reminder, or to clean up after an unused family (#59). */
  private async scheduleAlarm(): Promise<void> {
    const reminder = this.sql.exec('SELECT MIN(fire_at) AS t FROM reminders').one().t as
      | number
      | null;
    const morning = this.sql.exec('SELECT MIN(at) AS t FROM mornings').one().t as number | null;
    const last = this.lastActivity();
    const token = this.sql
      .exec(
        `SELECT MIN(COALESCE(last_seen_at, created_at)) AS t FROM devices
         WHERE revoked_at IS NULL AND push_token IS NOT NULL`,
      )
      .one().t as number | null;
    const unused = this.unusedSince();
    const times = [
      reminder,
      morning,
      last === null ? null : last + FAMILY_TTL_MS,
      unused === null ? null : unused + UNUSED_FAMILY_TTL_MS,
      token === null ? null : token + PUSH_TOKEN_TTL_MS,
    ].filter((t): t is number => t !== null);
    // Each setAlarm() is billed as a row written: only when the time changes.
    const next = times.length === 0 ? null : Math.min(...times);
    const current = await this.ctx.storage.getAlarm();
    if (next === current) return;
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }

  /** Durable Object alarm: push every reminder that is due, then wait for the next one. */
  async alarm(): Promise<void> {
    const now = Date.now();
    if (!this.expire(now)) {
      await this.wipe();
      return;
    }
    const due = this.sql
      .exec('SELECT tag, fire_at, body FROM reminders WHERE fire_at <= ?', now + 1000)
      .toArray();
    if (due.length > 0) {
      const tokens = this.pushTokens(null, true);
      const messages: PushMessage[] = [];
      for (const r of due) {
        for (const t of tokens) {
          if (!wantsReminder(t.filter, r.tag as string, r.fire_at as number)) continue;
          messages.push({
            token: t.token,
            data: { type: 'reminder', tag: r.tag as string, payload: r.body as string },
            priority: 'HIGH',
            ttlSeconds: REMINDER_TTL_SECONDS,
          });
        }
      }
      await this.send(messages);
      this.sql.exec('DELETE FROM reminders WHERE fire_at <= ?', now + 1000);
    }
    await this.startMornings(now);
    await this.scheduleAlarm();
  }

  private pushTokens(exceptDevice: string | null, remindersOnly: boolean) {
    return this.sql
      .exec(
        `SELECT id, push_token, reminder_filter FROM devices
         WHERE revoked_at IS NULL AND push_token IS NOT NULL AND id IS NOT ?
         ${remindersOnly ? 'AND reminders = 1' : ''}`,
        exceptDevice,
      )
      .toArray()
      .map((r) => ({
        device: r.id as string,
        token: r.push_token as string,
        filter: r.reminder_filter
          ? parseReminderFilter(JSON.parse(r.reminder_filter as string))
          : null,
      }));
  }

  private async nudge(sender: string, priority: 'HIGH' | 'NORMAL'): Promise<void> {
    const tokens = this.pushTokens(sender, false);
    await this.send(
      tokens.map((t) => ({
        token: t.token,
        data: { type: 'sync' },
        priority,
        ttlSeconds: SYNC_NUDGE_TTL_SECONDS,
        collapseKey: 'sync',
      })),
    );
  }

  /**
   * Starts the morning awake timers that are due (#108), each on its own phone only. One that
   * is too late (the relay was down) is dropped rather than shown with an old time.
   */
  private async startMornings(now: number): Promise<void> {
    const due = this.sql
      .exec(
        `SELECT m.device, m.at, m.until, m.props, d.live_start_token AS token
         FROM mornings m JOIN devices d ON d.id = m.device
         WHERE m.at <= ? AND d.revoked_at IS NULL`,
        now + 1000,
      )
      .toArray();
    this.sql.exec('DELETE FROM mornings WHERE at <= ?', now + 1000);
    for (const m of due) {
      const token = m.token as string | null;
      if (!token || !morningStillCurrent({ at: m.at as number, until: m.until as number }, now)) {
        continue;
      }
      const [result] = await sendActivityStarts(this.env, [token], {
        props: m.props as string,
        alert: 'Day started: awake timer on',
        staleAt: m.until as number,
        expiresAt: Math.min(m.until as number, (m.at as number) + 30 * 60_000),
      }).catch((): SendResult[] => ['failed']);
      if (result === 'invalid_token') {
        this.sql.exec('UPDATE devices SET live_start_token = NULL WHERE live_start_token = ?', token);
      }
    }
  }

  /** Starts the timer's Live Activity on the other phones' iPhones (#98). */
  private async liveStarts(sender: string, start: LiveStart): Promise<void> {
    const tokens = this.sql
      .exec(
        `SELECT live_start_token FROM devices
         WHERE revoked_at IS NULL AND live_start_token IS NOT NULL AND id IS NOT ?`,
        sender,
      )
      .toArray()
      .map((r) => r.live_start_token as string);
    if (tokens.length === 0) return;
    const results = await sendLiveStarts(this.env, tokens, start).catch(() =>
      tokens.map((): SendResult => 'failed'),
    );
    tokens.forEach((token, i) => {
      if (results[i] === 'invalid_token') {
        this.sql.exec('UPDATE devices SET live_start_token = NULL WHERE live_start_token = ?', token);
      }
    });
  }

  /** Sends pushes (FCM, or APNs for iPhones) and forgets tokens reported as dead. */
  private async send(all: PushMessage[]): Promise<void> {
    const messages = all.filter((m) => canPush(this.env, m.token));
    if (messages.length === 0) return;
    const failed = (list: PushMessage[]): SendResult[] => list.map(() => 'failed');
    const apple = messages.filter((m) => m.token.startsWith(APNS_PREFIX));
    const google = messages.filter((m) => !m.token.startsWith(APNS_PREFIX));
    const [appleResults, googleResults] = await Promise.all([
      sendApns(this.env, apple).catch(() => failed(apple)),
      sendPushes(this.env, google).catch(() => failed(google)),
    ]);
    const results: [PushMessage, SendResult][] = [
      ...apple.map((m, i): [PushMessage, SendResult] => [m, appleResults[i]]),
      ...google.map((m, i): [PushMessage, SendResult] => [m, googleResults[i]]),
    ];
    for (const [m, result] of results) {
      if (result === 'invalid_token') {
        this.sql.exec('UPDATE devices SET push_token = NULL WHERE push_token = ?', m.token);
      }
    }
  }
}
