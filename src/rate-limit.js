// Shared by login, refresh and writes, including reconnects in the same process.
const pauses = new Map();

export function retryAfterMs(response) {
  const header = response.headers?.['retry-after'];
  const delay = Number.isFinite(Number(header)) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  let seconds;
  try {
    const raw = response.rawBody ?? response.body;
    const body = Buffer.isBuffer(raw) || typeof raw === 'string' ? JSON.parse(raw.toString()) : raw;
    seconds = Number(body?.retry_after);
  } catch { /* Non-JSON rate limit response. */ }
  const delays = [delay, seconds * 1000].filter(ms => Number.isFinite(ms) && ms > 0);
  return delays.length ? Math.max(...delays) : 3600000;
}

export function guardRequests(client, username) {
  const key = username.trim().toLowerCase();
  function check() {
    const remaining = (pauses.get(key) ?? 0) - Date.now();
    if (remaining > 0) throw new Error('AnyList rate limited this account. Retry in ' + Math.ceil(remaining / 1000) + ' seconds.');
    pauses.delete(key);
  }
  const hooks = {
    beforeRequest: [check],
    afterResponse: [response => {
      if (response.statusCode === 429) {
        pauses.set(key, Math.max(pauses.get(key) ?? 0, Date.now() + retryAfterMs(response)));
        check();
      }
      return response;
    }]
  };
  client.authClient = client.authClient.extend({ hooks });
  client.client = client.client.extend({ hooks });
}
