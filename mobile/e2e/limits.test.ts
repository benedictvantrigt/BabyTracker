/// <reference types="node" />
// Integration test: the relay's family cap and stats endpoint (wrangler dev).
// Run with: npm run test:sync
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { RelayError } from '../src/sync/client';
import { createFamily, deleteFamily } from '../src/sync/setup';
import { phone } from './phone';
import { startRelay, type LocalRelay } from './relay-harness';

const STATS_TOKEN = 'test-stats-token';
let relay: LocalRelay;

before(async () => {
  relay = await startRelay(8890 + Math.floor(Math.random() * 100), {
    MAX_FAMILIES: '2',
    STATS_TOKEN,
  });
});
after(async () => {
  await relay.stop();
});

async function stats(authorization?: string) {
  const response = await fetch(`${relay.url}/v1/stats`, {
    headers: authorization ? { authorization } : {},
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('the family cap', () => {
  it('only shows the stats with the token', async () => {
    assert.equal((await stats()).status, 404);
    assert.equal((await stats('Bearer wrong')).status, 404);
    assert.deepEqual(await stats(`Bearer ${STATS_TOKEN}`), {
      status: 200,
      body: { families: 0, maxFamilies: 2 },
    });
  });

  it('refuses new families when full, and frees a place when one is deleted', async () => {
    const [a, b, c] = [await phone(), await phone(), await phone()];
    await createFamily(a, relay.url);
    await createFamily(b, relay.url);
    assert.equal((await stats(`Bearer ${STATS_TOKEN}`)).body.families, 2);

    const full = await createFamily(c, relay.url).then(
      () => assert.fail('the relay took a third family'),
      (e: unknown) => e,
    );
    assert.ok(full instanceof RelayError);
    assert.deepEqual([full.status, full.code], [503, 'family_limit']);
    assert.match(full.message, /Partner sync is full/);

    await deleteFamily(a);
    assert.equal((await stats(`Bearer ${STATS_TOKEN}`)).body.families, 1);
    await createFamily(await phone(), relay.url);
    assert.equal((await stats(`Bearer ${STATS_TOKEN}`)).body.families, 2);
  });
});
