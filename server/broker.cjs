'use strict';
// Same fixed room contract as the hosted custom-agent proxy. No arbitrary API proxy.
function validateConfig(env) {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3004');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/' || (!local && origin.protocol !== 'https:') || !['http:', 'https:'].includes(origin.protocol)) throw Error('APP_ORIGIN must be an HTTPS origin, or localhost for development.');
  const enabled = (env.INSPECTION_BROKER_ENABLED || 'false').trim().toLowerCase();
  if (!['true', 'false'].includes(enabled)) throw Error('INSPECTION_BROKER_ENABLED must be true or false.');
  const upstream = new URL(env.MEDIASFU_API_BASE || 'https://mediasfu.com');
  if (!['https://mediasfu.com', 'https://staging.mediasfu.com'].includes(upstream.origin) || upstream.pathname !== '/' || upstream.search || upstream.hash || upstream.username || upstream.password) throw Error('MEDIASFU_API_BASE must be a supported MediaSFU HTTPS origin.');
  if (enabled === 'true' && (!/^[A-Za-z0-9_-]+$/.test(env.MEDIASFU_API_USERNAME || '') || !/^[A-Za-z0-9_-]{32,}$/.test(env.MEDIASFU_API_KEY || ''))) throw Error('Set server-only MEDIASFU_API_USERNAME and MEDIASFU_API_KEY.');
  const port = Number(env.PORT || 3004);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('PORT must be 1024–65535.');
  return { origin: origin.origin, enabled: enabled === 'true', upstream: upstream.origin, port,
    username: env.MEDIASFU_API_USERNAME, key: env.MEDIASFU_API_KEY };
}
function roomPayload() {
  return { action: 'create', userName: 'agent', duration: 10, capacity: 2, eventType: 'conference',
    recordOnly: true, dataBuffer: true, bufferType: 'all', enableAiNotes: false,
    meetingRoomParams: { itemPageLimit: 2, mediaType: 'video', addCoHost: false,
      targetOrientation: 'neutral', targetOrientationHost: 'neutral', targetResolution: 'QnHD', targetResolutionHost: 'QnHD',
      type: 'webinar', audioSetting: 'disallow', videoSetting: 'disallow', screenshareSetting: 'disallow', chatSetting: 'disallow' } };
}
function createBroker(config, fetchImpl = fetch) {
  const attempts = new Map();
  let started = Date.now(), count = 0;
  return async ({ origin, key, body }) => {
    if (origin !== config.origin) return { status: 403, data: { message: 'Origin is not allowed.' } };
    if (!config.enabled) return { status: 503, data: { message: 'Live AI is not configured. Follow the starter setup guide.' } };
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key || '')) return { status: 400, data: { message: 'A valid idempotency key is required.' } };
    if (body?.userName !== 'agent' || Object.keys(body || {}).some(k => k !== 'userName')) return { status: 400, data: { message: 'Invalid inspection room request.' } };
    if (Date.now() - started > 600000) { attempts.clear(); count = 0; started = Date.now(); }
    if (attempts.has(key)) return attempts.get(key);
    if (++count > 10) return { status: 429, data: { message: 'Demo quota reached. Wait ten minutes before trying again.' } };
    const pending = (async () => {
      try {
        const response = await fetchImpl(config.upstream + '/v1/rooms/', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.username}:${config.key}`, 'Idempotency-Key': key },
          body: JSON.stringify(roomPayload()),
        });
        if (!response.ok) return { status: response.status, data: { message: 'MediaSFU could not create the room. Check server configuration and account capability.' } };
        const data = await response.json();
        if (data.success === false || !(data.roomName || data.meetingID)) return { status: 502, data: { message: 'Room response was incomplete.' } };
        // Only the SDK room envelope, never raw upstream errors or account keys.
        const result = {};
        for (const field of ['success', 'roomName', 'meetingID', 'secret', 'link', 'publicURL', 'secureCode']) if (Object.hasOwn(data, field)) result[field] = data[field];
        return { status: response.status, data: result };
      } catch (_) { return { status: 502, data: { message: 'Unable to create the room. Retry with the same request key.' } }; }
    })();
    attempts.set(key, pending);
    return pending;
  };
}
module.exports = { validateConfig, roomPayload, createBroker };
