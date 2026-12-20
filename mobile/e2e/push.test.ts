/// <reference types="node" />
// Integration test for phase 3: the relay pushes sync nudges and due reminders through
// a fake FCM (and Google OAuth) server, with a real RS256 service-account login.
// Run with: npm run test:sync
import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { dutyWeekdayIn } from '../../relay/src/reminder-filter';
import { DEFAULT_DASHBOARD } from '../src/domain/dashboard';
import { openReminder, publishReminders } from '../src/sync/reminders';
import { createFamily, joinFamily, loadEngine } from '../src/sync/setup';
import { phone, type Phone } from './phone';
import { startRelay, type LocalRelay } from './relay-harness';

interface Sent {
  token: string;
  data: Record<string, string>;
  priority: string;
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
let google: Server;
let relay: LocalRelay;
let sent: Sent[] = [];
let tokenRequests = 0;
/** Live Activity starts the relay sent to the fake APNs (#98, #108). */
let activityStarts: { token: string; aps: Record<string, unknown> }[] = [];
const apnsKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => resolve(body));
  });
}

before(async () => {
  google = createServer(async (req, res) => {
    const body = await readBody(req);
    if (req.url === '/token') {
      // Verify the relay's service-account JWT like Google would.
      const assertion = new URLSearchParams(body).get('assertion') ?? '';
      const [header, claims, signature] = assertion.split('.');
      const ok = createVerify('RSA-SHA256')
        .update(`${header}.${claims}`)
        .verify(publicKey, Buffer.from(signature, 'base64url'));
      const payload = JSON.parse(Buffer.from(claims, 'base64url').toString());
      if (!ok || payload.scope !== 'https://www.googleapis.com/auth/firebase.messaging') {
        res.writeHead(401).end('{}');
        return;
      }
      tokenRequests += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ access_token: 'test-access', expires_in: 3600 }));
      return;
    }
    const apns = /^\/3\/device\/([0-9a-f]+)$/.exec(req.url ?? '');
    if (apns && req.headers['apns-push-type'] === 'liveactivity') {
      activityStarts.push({ token: apns[1], aps: JSON.parse(body).aps });
      res.writeHead(200).end();
      return;
    }
    if (req.url === '/v1/projects/test-project/messages:send') {
      if (req.headers.authorization !== 'Bearer test-access') {
        res.writeHead(401).end('{}');
        return;
      }
      const { message } = JSON.parse(body);
      if (message.token === 'dead-token') {
        res
          .writeHead(404)
          .end('{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}');
        return;
      }
      sent.push({ token: message.token, data: message.data, priority: message.android.priority });
      res.writeHead(200).end('{"name":"projects/test-project/messages/1"}');
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => google.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(google.address() as AddressInfo).port}`;
  relay = await startRelay(8890 + Math.floor(Math.random() * 100), {
    FCM_API_BASE: base,
    FCM_SERVICE_ACCOUNT: JSON.stringify({
      project_id: 'test-project',
      client_email: 'relay@test-project.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      token_uri: `${base}/token`,
    }),
    APNS_API_BASE: base,
    APNS_KEY_P8: apnsKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    APNS_KEY_ID: 'TESTKEY123',
    APNS_TEAM_ID: 'TESTTEAM12',
  });
});

after(async () => {
  await relay.stop();
  google.close();
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 8000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await wait(100);
  }
}

async function family(): Promise<[Phone, Phone]> {
  const a = await phone();
  const b = await phone();
  await a.repo.addChild('Micky', null);
  const engineA = await createFamily(a, relay.url);
  await joinFamily(b, (await engineA.createInvite()).code);
  return [a, b];
}

const engineOf = async (p: Phone) => (await loadEngine(p))!;

describe('push through the relay', () => {
  it('nudges the other phone after a change, with high priority only for timers', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const eb = await engineOf(b);
    assert.deepEqual(await ea.client.updateDevice('token-a', true), { ok: true, push: true });
    await eb.client.updateDevice('token-b', true);
    const [child] = await a.repo.listChildren();

    sent = [];
    const t = Date.now();
    await a.repo.addEntry(child.id, {
      kind: 'diaper',
      start: t,
      end: t,
      data: { wet: true, solid: false },
    });
    await ea.sync();
    await until(() => sent.length > 0);
    assert.deepEqual(sent, [{ token: 'token-b', data: { type: 'sync' }, priority: 'NORMAL' }]);
    assert.ok(tokenRequests >= 1);

    sent = [];
    await a.repo.startTimer(child.id, 'sleep', { nap: true });
    await ea.sync();
    await until(() => sent.length > 0);
    assert.deepEqual(sent, [{ token: 'token-b', data: { type: 'sync' }, priority: 'HIGH' }]);
  });

  it('turns away the same registration repeated within seconds (loop of old versions)', async () => {
    const [a] = await family();
    const ea = await engineOf(a);
    await ea.client.updateDevice('token-loop', true);
    await assert.rejects(ea.client.updateDevice('token-loop', true), (e: { status?: number }) => {
      assert.equal(e.status, 429);
      return true;
    });
    // A changed registration goes through at once.
    await ea.client.updateDevice('token-loop', false);
  });

  it('pushes due reminders to phones that want them, encrypted', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const eb = await engineOf(b);
    await ea.client.updateDevice('token-a2', true);
    await eb.client.updateDevice('token-b2', false); // reminders off on B

    sent = [];
    const basis = (await a.repo.getSyncState())!.lastSeq;
    const body = ea.sealReminder(
      JSON.stringify({ title: 'Nap time', body: 'Micky has been awake 1h 30m', alarm: false }),
    );
    assert.deepEqual(
      await ea.client.setReminders(basis, [{ tag: 'nap-0', fireAt: Date.now() + 1500, body }]),
      { applied: true },
    );
    // A set computed from an older log is ignored.
    assert.deepEqual(await eb.client.setReminders(basis - 1, []), { applied: false });

    await until(() => sent.some((m) => m.data.type === 'reminder'), 10_000);
    const reminders = sent.filter((m) => m.data.type === 'reminder');
    assert.deepEqual(
      reminders.map((m) => m.token),
      ['token-a2'],
    );
    assert.equal(reminders[0].priority, 'HIGH');
    assert.equal(reminders[0].data.tag, 'nap-0');
    assert.ok(!reminders[0].data.payload.includes('Micky'), 'relay only sees ciphertext');
    // Any phone of the family can open it.
    assert.deepEqual(openReminder(eb, reminders[0].data.payload), {
      title: 'Nap time',
      body: 'Micky has been awake 1h 30m',
      alarm: false,
    });
  });

  it('starts the morning awake timer on its own iPhone at the day start (#108)', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const startA = 'a1'.repeat(32);
    await ea.client.updateDevice(null, false, undefined, undefined, startA);
    await (await engineOf(b)).client.updateDevice(null, false, undefined, undefined, 'b2'.repeat(32));
    const props = JSON.stringify({ title: 'Awake since 07:00', subtitle: 'Nap 1 of 3 at 09:15' });
    const at = Date.now() + 1500;
    activityStarts = [];
    await ea.client.setMornings([
      { at, until: at + 60_000, props },
      { at: at + 24 * 60 * 60_000, until: at + 25 * 60 * 60_000, props },
    ]);
    await until(() => activityStarts.length > 0, 10_000);
    await wait(500);
    // Only A's own iPhone, once, with the props as the phone sent them.
    assert.deepEqual(
      activityStarts.map((s) => s.token),
      [startA],
    );
    const aps = activityStarts[0].aps;
    assert.equal(aps.event, 'start');
    assert.deepEqual(aps['content-state'], { name: 'TimerActivity', props });
    assert.equal(aps['stale-date'], Math.floor((at + 60_000) / 1000));

    // Cleared: nothing more starts. Unusable lists are refused.
    await ea.client.setMornings([]);
    await assert.rejects(ea.client.setMornings([{ at, until: at, props }]));
    await assert.rejects(
      ea.client.setMornings([{ at: Date.now() + 1000, until: Date.now() + 60_000, props: '{"name":"Micky"}' }]),
    );
  });

  it('leaves out reminders a phone does not want: kind and duty days', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const zone = 'Europe/Amsterdam';
    const today = dutyWeekdayIn(Date.now(), zone, 0);
    const every = [0, 1, 2, 3, 4, 5, 6];
    // A: every kind, but not on duty today. B: on duty, feeds only.
    await ea.client.updateDevice('token-a5', true, undefined, {
      ids: ['nap', 'wake', 'bed', 'feed'],
      dutyDays: every.filter((d) => d !== today),
      dayStartMinute: 0,
      timeZone: zone,
    });
    await (await engineOf(b)).client.updateDevice('token-b5', true, undefined, {
      ids: ['feed'],
      dutyDays: every,
      dayStartMinute: 0,
      timeZone: zone,
    });

    sent = [];
    const basis = (await a.repo.getSyncState())!.lastSeq;
    const body = ea.sealReminder(JSON.stringify({ title: 'Due', body: '', alarm: false }));
    const fireAt = Date.now() + 1500;
    await ea.client.setReminders(basis, [
      { tag: 'nap-0', fireAt, body },
      { tag: 'feed-0', fireAt, body },
    ]);
    await until(() => sent.some((m) => m.data.type === 'reminder'), 10_000);
    await wait(500);
    assert.deepEqual(
      sent.filter((m) => m.data.type === 'reminder').map((m) => [m.token, m.data.tag]),
      [['token-b5', 'feed-0']],
    );
  });

  it('replaces pending reminders when the log changes', async () => {
    const [a] = await family();
    const ea = await engineOf(a);
    await ea.client.updateDevice('token-a3', true);
    const [child] = await a.repo.listChildren();
    // A sleep that ended a minute ago: nap reminder due in ~89 minutes, nothing due now.
    const end = Date.now() - 60_000;
    await a.repo.addEntry(child.id, {
      kind: 'sleep',
      start: end - 3600_000,
      end,
      data: { nap: true },
    });
    await ea.sync();
    sent = [];
    await publishReminders(a.repo, ea);
    // The log changes; replace with an immediate one to prove the earlier set was replaced,
    // not added to.
    // One moment: two Date.now() calls can differ, and a diaper change has no duration.
    const changed = Date.now();
    await a.repo.addEntry(child.id, {
      kind: 'diaper',
      start: changed,
      end: changed,
      data: { wet: true, solid: false },
    });
    await ea.sync();
    const basis = (await a.repo.getSyncState())!.lastSeq;
    await ea.client.setReminders(basis, [
      {
        tag: 'feed-0',
        fireAt: Date.now() + 1000,
        body: ea.sealReminder('{"title":"Feed","body":"x","alarm":true}'),
      },
    ]);
    await until(() => sent.some((m) => m.data.type === 'reminder'), 10_000);
    await wait(1500);
    assert.deepEqual(
      sent.filter((m) => m.data.type === 'reminder').map((m) => m.data.tag),
      ['feed-0'],
    );
  });

  it('keeps the stored reminders when another phone publishes them for the same log', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const eb = await engineOf(b);
    await ea.client.updateDevice('token-a6', true);
    sent = [];
    const basis = (await a.repo.getSyncState())!.lastSeq;
    const fireAt = Date.now() + 1500;
    await ea.client.setReminders(basis, [
      { tag: 'feed-0', fireAt, body: ea.sealReminder('{"title":"Feed","body":"a","alarm":true}') },
    ]);
    // B computes the same set from the same log; its text differs here only to show that
    // the relay kept A's.
    assert.deepEqual(
      await eb.client.setReminders(basis, [
        { tag: 'feed-0', fireAt, body: eb.sealReminder('{"title":"Feed","body":"b","alarm":true}') },
      ]),
      { applied: true },
    );
    await until(() => sent.some((m) => m.data.type === 'reminder'), 10_000);
    await wait(1000);
    const reminders = sent.filter((m) => m.data.type === 'reminder');
    assert.deepEqual(
      reminders.map((m) => m.data.tag),
      ['feed-0'],
    );
    assert.equal(openReminder(eb, reminders[0].data.payload)?.body, 'a');
  });

  it('forgets tokens FCM reports as unregistered', async () => {
    const [a, b] = await family();
    const ea = await engineOf(a);
    const eb = await engineOf(b);
    await eb.client.updateDevice('dead-token', true);
    const [child] = await a.repo.listChildren();
    const t = Date.now();
    await a.repo.addEntry(child.id, {
      kind: 'diaper',
      start: t,
      end: t,
      data: { wet: true, solid: false },
    });
    await ea.sync();
    await wait(1500);
    sent = [];
    await eb.client.updateDevice('token-b4', true); // re-registers fine
    await a.repo.addEntry(child.id, {
      kind: 'diaper',
      start: t,
      end: t,
      data: { wet: false, solid: true },
    });
    await ea.sync();
    await until(() => sent.length > 0);
    assert.deepEqual(
      sent.map((m) => m.token),
      ['token-b4'],
    );
  });

  it('shares reminder rules between phones but keeps per-phone choices', async () => {
    const [a, b] = await family();
    await b.repo.updateSettings({
      napReminders: false,
      dashboardLayout: { order: DEFAULT_DASHBOARD.order, off: ['sleep'] },
    });
    await a.repo.updateSettings({
      awakeWindowMinutes: 120,
      feedAlarmNight: false,
      sleepSchedule: false,
      scheduleStage: 'm6',
      napLeadMinutes: 25,
      nightSleep: false,
    });
    await (await engineOf(a)).sync();
    await (await engineOf(b)).sync();
    const s = await b.repo.getSettings();
    assert.equal(s.awakeWindowMinutes, 120);
    // Reminder switches are each phone's own (0.14.1): B keeps its night alarm.
    assert.equal(s.feedAlarmNight, true);
    assert.equal(s.sleepSchedule, false);
    assert.equal(s.scheduleStage, 'm6');
    assert.equal(s.napLeadMinutes, 25);
    assert.equal(s.nightSleep, false);
    assert.equal(s.napReminders, false);
    assert.deepEqual(s.dashboardLayout.off, ['sleep']);
  });
});
