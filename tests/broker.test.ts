import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBroker, roomPayload, validateConfig } from '../server/broker.ts';

const env = { APP_ORIGIN: 'http://localhost:3004', INSPECTION_BROKER_ENABLED: 'true', MEDIASFU_API_USERNAME: 'fixture', MEDIASFU_API_KEY: 'k'.repeat(64) };

test('unsafe origins, typo flags and unsupported upstreams fail closed', () => {
  const changes = [
    { APP_ORIGIN: 'http://example.com' },
    { INSPECTION_BROKER_ENABLED: 'tru' },
    { MEDIASFU_API_BASE: 'https://example.com' },
    { MEDIASFU_API_BASE: 'https://mediasfu.com/other' },
    { MEDIASFU_API_KEY: '' },
  ];
  for (const change of changes) assert.throws(() => validateConfig({ ...env, ...change }));
});

test('disabled broker and wrong origin make no upstream calls', async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; throw Error('must not run'); };
  assert.equal((await createBroker(validateConfig({}), fetcher)({ origin: 'http://localhost:3004' })).status, 503);
  assert.equal((await createBroker(validateConfig(env), fetcher)({ origin: 'https://evil.example' })).status, 403);
  assert.equal(calls, 0);
});

test('concurrent retries share one fixed room request; no account key is returned', async () => {
  let calls = 0;
  const broker = createBroker(validateConfig(env), async (url, init) => {
    calls++;
    assert.equal(url, 'https://mediasfu.com/v1/rooms/');
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer fixture:${'k'.repeat(64)}`);
    assert.deepEqual(JSON.parse(String(init?.body)), roomPayload());
    return new Response(JSON.stringify({ success: true, roomName: 'sfixture', secret: 'room-only', apiKey: 'must-not-leak' }), { status: 201 });
  });
  const request = { origin: env.APP_ORIGIN, key: 'inspection-fixture-0001', body: { userName: 'agent' } };
  const results = await Promise.all([broker(request), broker(request)]);
  assert.equal(calls, 1);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[0], { status: 201, data: { success: true, roomName: 'sfixture', secret: 'room-only' } });
  assert.equal((await broker({ ...request, key: 'inspection-fixture-0002', body: { userName: 'agent', duration: 999 } })).status, 400);
});

test('upstream errors do not expose raw response or mint another room on retry', async () => {
  let calls = 0;
  const broker = createBroker(validateConfig(env), async () => { calls++; return new Response('secret raw provider failure', { status: 500 }); });
  const request = { origin: env.APP_ORIGIN, key: 'inspection-fixture-0003', body: { userName: 'agent' } };
  const answer = await broker(request);
  assert.equal(answer.status, 500);
  assert.doesNotMatch(JSON.stringify(answer), /secret raw/);
  await broker(request);
  assert.equal(calls, 1);
});
