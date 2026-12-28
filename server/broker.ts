// The one room request this server makes for the browser. It is not a general way to call MediaSFU.

export interface BrokerConfig {
  origin: string;
  enabled: boolean;
  upstream: string;
  port: number;
  username?: string;
  key?: string;
}

type Env = Readonly<Record<string, string | undefined>>;

export function validateConfig(env: Env): BrokerConfig {
  const origin = new URL(env.APP_ORIGIN || 'http://localhost:3004');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  if (
    origin.username || origin.password || origin.search || origin.hash || origin.pathname !== '/'
    || (!local && origin.protocol !== 'https:') || !['http:', 'https:'].includes(origin.protocol)
  ) throw Error('APP_ORIGIN must be an HTTPS origin, or localhost for development.');

  const enabled = (env.INSPECTION_BROKER_ENABLED || 'false').trim().toLowerCase();
  if (!['true', 'false'].includes(enabled)) throw Error('INSPECTION_BROKER_ENABLED must be true or false.');

  const upstream = new URL(env.MEDIASFU_API_BASE || 'https://mediasfu.com');
  if (
    !['https://mediasfu.com', 'https://staging.mediasfu.com'].includes(upstream.origin)
    || upstream.pathname !== '/' || upstream.search || upstream.hash || upstream.username || upstream.password
  ) throw Error('MEDIASFU_API_BASE must be a supported MediaSFU HTTPS origin.');

  if (
    enabled === 'true'
    && (!/^[A-Za-z0-9_-]+$/.test(env.MEDIASFU_API_USERNAME || '') || !/^[A-Za-z0-9_-]{32,}$/.test(env.MEDIASFU_API_KEY || ''))
  ) throw Error('Set server-only MEDIASFU_API_USERNAME and MEDIASFU_API_KEY.');

  const port = Number(env.PORT || 3004);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('PORT must be 1024–65535.');

  return {
    origin: origin.origin,
    enabled: enabled === 'true',
    upstream: upstream.origin,
    port,
    username: env.MEDIASFU_API_USERNAME,
    key: env.MEDIASFU_API_KEY,
  };
}

/** Ten minutes, two seats: the customer and the AI guide. */
export function roomPayload() {
  return {
    action: 'create', userName: 'agent', duration: 10, capacity: 2, eventType: 'conference',
    recordOnly: true, dataBuffer: true, bufferType: 'all', enableAiNotes: false,
    meetingRoomParams: {
      itemPageLimit: 2, mediaType: 'video', addCoHost: false,
      targetOrientation: 'neutral', targetOrientationHost: 'neutral', targetResolution: 'QnHD', targetResolutionHost: 'QnHD',
      type: 'webinar', audioSetting: 'disallow', videoSetting: 'disallow', screenshareSetting: 'disallow', chatSetting: 'disallow',
    },
  };
}

// What the browser gets of MediaSFU's answer: the room, never raw errors or account keys.
const ROOM_FIELDS = ['success', 'roomName', 'meetingID', 'secret', 'link', 'publicURL', 'secureCode'] as const;

export type RoomAnswer = Partial<Record<(typeof ROOM_FIELDS)[number], unknown>>;

export interface BrokerRequest {
  origin?: string;
  key?: string;
  body?: unknown;
}

export interface BrokerAnswer {
  status: number;
  data: RoomAnswer | { message: string };
}

const refuse = (status: number, message: string): BrokerAnswer => ({ status, data: { message } });

function isRoomRequest(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  return (body as { userName?: unknown }).userName === 'agent' && Object.keys(body).every((key) => key === 'userName');
}

export function createBroker(config: BrokerConfig, fetchImpl: typeof fetch = fetch) {
  const attempts = new Map<string, Promise<BrokerAnswer>>();
  let started = Date.now();
  let count = 0;

  const createRoom = async (key: string): Promise<BrokerAnswer> => {
    try {
      const response = await fetchImpl(`${config.upstream}/v1/rooms/`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.username}:${config.key}`,
          'Idempotency-Key': key,
        },
        body: JSON.stringify(roomPayload()),
      });
      if (!response.ok) return refuse(response.status, 'MediaSFU could not create the room. Check server configuration and account capability.');
      const data = (await response.json()) as RoomAnswer;
      if (data.success === false || !(data.roomName || data.meetingID)) return refuse(502, 'Room response was incomplete.');
      const room: RoomAnswer = {};
      for (const field of ROOM_FIELDS) if (Object.hasOwn(data, field)) room[field] = data[field];
      return { status: response.status, data: room };
    } catch {
      return refuse(502, 'Unable to create the room. Retry with the same request key.');
    }
  };

  return async ({ origin, key = '', body }: BrokerRequest): Promise<BrokerAnswer> => {
    if (origin !== config.origin) return refuse(403, 'Origin is not allowed.');
    if (!config.enabled) return refuse(503, 'Live AI is not configured. Follow the starter setup guide.');
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key)) return refuse(400, 'A valid idempotency key is required.');
    if (!isRoomRequest(body)) return refuse(400, 'Invalid inspection room request.');
    if (Date.now() - started > 600000) {
      attempts.clear();
      count = 0;
      started = Date.now();
    }
    const earlier = attempts.get(key);
    if (earlier) return earlier;
    if (++count > 10) return refuse(429, 'Demo quota reached. Wait ten minutes before trying again.');
    const pending = createRoom(key);
    attempts.set(key, pending);
    return pending;
  };
}
