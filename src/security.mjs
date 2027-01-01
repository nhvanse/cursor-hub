import crypto from 'node:crypto';

const COOKIE_NAME = 'cursor_hub_session';

export function generateToken() {
  return crypto.randomBytes(24).toString('base64url');
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function parseCookies(header) {
  const map = {};
  if (!header) return map;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = decodeURIComponent(part.slice(idx + 1).trim());
    map[k] = v;
  }
  return map;
}

export function isLoopbackHost(hostHeader, expectedPort = null) {
  if (!hostHeader) return false;
  const lower = String(hostHeader).toLowerCase().trim();
  // Support localhost:PORT, 127.0.0.1:PORT, [::1]:PORT
  let host = lower;
  let port = null;
  if (lower.startsWith('[')) {
    const end = lower.indexOf(']');
    if (end === -1) return false;
    host = lower.slice(0, end + 1);
    if (lower[end + 1] === ':') port = Number(lower.slice(end + 2));
  } else if (lower.includes(':')) {
    const [h, p] = lower.split(':');
    host = h;
    port = Number(p);
  }
  const okHost = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  if (!okHost) return false;
  if (expectedPort != null && port != null && port !== Number(expectedPort)) {
    return false;
  }
  return true;
}

export function isAllowedOrigin(originHeader, expectedPort = null) {
  if (!originHeader) return true; // non-browser CLI clients omit Origin
  try {
    const u = new URL(originHeader);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const okHost = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
    if (!okHost) return false;
    if (expectedPort != null && u.port && Number(u.port) !== Number(expectedPort)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export class HubSecurity {
  constructor(port, opts = {}) {
    this.port = port;
    this.bootstrapToken = opts.bootstrapToken || generateToken();
    this.sessions = new Map(); // sessionId -> { createdAt, csrf }
    this.disableAuth = Boolean(opts.disableAuth);
  }

  checkHostAndOrigin(req) {
    if (!isLoopbackHost(req.headers.host, this.port)) {
      return { ok: false, status: 401, error: 'Unauthorized Host (loopback localhost/127.0.0.1 with matching port required)' };
    }
    if (req.headers.origin && !isAllowedOrigin(req.headers.origin, this.port)) {
      return { ok: false, status: 403, error: 'Forbidden Origin (match local and remote ssh -L ports)' };
    }
    return { ok: true };
  }

  bootstrap(token) {
    if (!this.disableAuth && !safeEqual(String(token || ''), this.bootstrapToken)) {
      return null;
    }
    const sessionId = generateToken();
    const csrf = generateToken();
    this.sessions.set(sessionId, { createdAt: Date.now(), csrf });
    return {
      sessionId,
      csrf,
      cookieHeader: `${COOKIE_NAME}=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Strict; Path=/`,
    };
  }

  isAuthenticated(req, urlObj = null) {
    if (this.disableAuth) return true;
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const tok = authHeader.slice(7).trim();
      if (safeEqual(tok, this.bootstrapToken)) return true;
    }
    const cookies = parseCookies(req.headers.cookie || '');
    const sid = cookies[COOKIE_NAME];
    if (sid && this.sessions.has(sid)) return true;
    // Allow token query param solely for EventSource if cookie blocked
    if (urlObj) {
      const qt = urlObj.searchParams.get('token');
      if (qt && safeEqual(qt, this.bootstrapToken)) return true;
    }
    return false;
  }
}
