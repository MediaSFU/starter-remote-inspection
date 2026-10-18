const {test} = require('node:test');
const assert = require('node:assert/strict');
const {validateConfig, roomPayload, createBroker} = require('../server/broker.cjs');
const env = {APP_ORIGIN:'http://localhost:3004', INSPECTION_BROKER_ENABLED:'true', MEDIASFU_API_USERNAME:'fixture', MEDIASFU_API_KEY:'k'.repeat(64)};
test('unsafe origins, typo flags and unsupported upstreams fail closed', () => {
  for (const extra of [{APP_ORIGIN:'http://example.com'}, {INSPECTION_BROKER_ENABLED:'tru'}, {MEDIASFU_API_BASE:'https://example.com'}, {MEDIASFU_API_BASE:'https://mediasfu.com/other'}, {MEDIASFU_API_KEY:''}]) assert.throws(() => validateConfig({...env,...extra}));
});
test('disabled broker and wrong origin make no upstream calls', async () => {
  let calls=0; const fetcher=()=>{calls++; throw Error('must not run');};
  assert.equal((await createBroker(validateConfig({}),fetcher)({origin:'http://localhost:3004'})).status,503);
  assert.equal((await createBroker(validateConfig(env),fetcher)({origin:'https://evil.example'})).status,403);
  assert.equal(calls,0);
});
test('concurrent retries share one fixed room request; no account key is returned', async () => {
  let calls=0;
  const broker=createBroker(validateConfig(env),async(url,init)=>{
    calls++; assert.equal(url,'https://mediasfu.com/v1/rooms/');
    assert.equal(init.headers.Authorization,'Bearer fixture:'+'k'.repeat(64));
    assert.deepEqual(JSON.parse(init.body),roomPayload());
    return new Response(JSON.stringify({success:true,roomName:'sfixture',secret:'room-only',apiKey:'must-not-leak'}),{status:201});
  });
  const req={origin:env.APP_ORIGIN,key:'inspection-fixture-0001',body:{userName:'agent'}};
  const results=await Promise.all([broker(req),broker(req)]);
  assert.equal(calls,1);assert.deepEqual(results[0],results[1]);assert.equal(results[0].data.apiKey,undefined);
  assert.equal((await broker({...req,key:'inspection-fixture-0002',body:{userName:'agent',duration:999}})).status,400);
});
test('upstream errors do not expose raw response or mint another room on retry',async()=>{
  let calls=0;const broker=createBroker(validateConfig(env),async()=>{calls++;return new Response('secret raw provider failure',{status:500});});
  const req={origin:env.APP_ORIGIN,key:'inspection-fixture-0003',body:{userName:'agent'}};
  assert.equal((await broker(req)).status,500);await broker(req);assert.equal(calls,1);
});
