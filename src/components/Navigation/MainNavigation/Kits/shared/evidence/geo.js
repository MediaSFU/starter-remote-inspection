/**
 * One geolocation reading with its accuracy, or an explicit reason there is
 * none. Evidence should say "location denied" rather than silently omit it.
 */
export function readGeolocation({ timeoutMs = 10000, maximumAgeMs = 30000, geolocation } = {}) {
  const at = new Date().toISOString();
  const api = geolocation || (typeof navigator !== 'undefined' ? navigator.geolocation : undefined);
  if (!api) return Promise.resolve({ status: 'unsupported', at });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const guard = setTimeout(() => finish({ status: 'timeout', at }), timeoutMs + 1000);
    api.getCurrentPosition(
      (position) => {
        clearTimeout(guard);
        const { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed } = position.coords;
        finish({
          status: 'ok',
          at: new Date(position.timestamp || Date.now()).toISOString(),
          lat: Number(latitude.toFixed(6)),
          lng: Number(longitude.toFixed(6)),
          accuracyM: Math.round(accuracy),
          ...(Number.isFinite(altitude) ? { altitudeM: Math.round(altitude), altitudeAccuracyM: Math.round(altitudeAccuracy || 0) } : {}),
          ...(Number.isFinite(heading) ? { headingDeg: Math.round(heading) } : {}),
          ...(Number.isFinite(speed) ? { speedMps: Number(speed.toFixed(1)) } : {}),
        });
      },
      (error) => {
        clearTimeout(guard);
        const status = error?.code === 1 ? 'denied' : error?.code === 3 ? 'timeout' : 'unavailable';
        finish({ status, at });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: maximumAgeMs },
    );
  });
}

export function describeGeo(geo) {
  if (!geo) return 'Location not recorded';
  if (geo.status === 'ok') return `${geo.lat.toFixed(5)}, ${geo.lng.toFixed(5)} (±${geo.accuracyM} m)`;
  if (geo.status === 'denied') return 'Location declined by the customer';
  if (geo.status === 'unsupported') return 'Location not available on this device';
  return 'Location could not be read';
}

/**
 * Device clock against the page's server clock (HTTP Date header, second
 * resolution). A phone clock can be set to anything; this records how far off
 * it was when the evidence was taken.
 */
export async function checkClock({ url = '/manifest.json', fetchImpl } = {}) {
  const doFetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch : null);
  if (!doFetch) return { status: 'unsupported' };
  try {
    const sent = Date.now();
    const response = await doFetch(`${url}${url.includes('?') ? '&' : '?'}clock=${sent}`, { method: 'HEAD', cache: 'no-store' });
    const received = Date.now();
    const header = response.headers?.get?.('date');
    const server = header ? Date.parse(header) : NaN;
    if (!Number.isFinite(server)) return { status: 'unavailable' };
    const midpoint = Math.round((sent + received) / 2);
    return {
      status: 'ok',
      source: 'http-date',
      serverTime: new Date(server).toISOString(),
      deviceOffsetMs: midpoint - server,
      roundTripMs: received - sent,
    };
  } catch (_) {
    return { status: 'unavailable' };
  }
}
