import cors from 'cors';

/**
 * Protects a dashboard that listens on a private address (localhost, a tailnet IP) from the
 * browser it is opened in. A page the owner visits can send requests from the owner's own browser,
 * with the owner's network position; this keeps such a page from changing anything (CSRF), reading
 * anything (CORS) or reaching the server under its own name (DNS rebinding).
 *
 *  - No wildcard CORS. The dashboard is same-origin; `SCOUT_CORS_ORIGINS` lists any other origin.
 *  - A state-changing request must be same-origin: `Sec-Fetch-Site` says so, or, for a browser that
 *    does not send it, `Origin` must match `Host`. A request with neither header is not a browser
 *    (curl, a script) and passes: CSRF needs a browser, and a browser always sends one of them.
 *  - `SCOUT_ALLOWED_HOSTS`: when set, only these Host names are served. This is what stops DNS
 *    rebinding, where the attacker's own name resolves to the private address and every request
 *    then looks same-origin.
 *  - Headers: no sniffing, no framing (a hostile page cannot overlay the approve buttons), no referrer.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** @param {string | undefined} value */
export function parseList(value) {
  return (value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** "Host: open.zero:3000" -> "open.zero"; an IPv6 literal keeps its brackets. */
/** @param {string | undefined} hostHeader */
function hostName(hostHeader) {
  const h = String(hostHeader ?? '').toLowerCase();
  return h.startsWith('[') ? h.slice(0, h.indexOf(']') + 1) : h.split(':')[0];
}

/** @param {import('express').Request} req */
function isSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site) return site === 'same-origin' || site === 'none';
  const origin = req.headers.origin;
  if (origin === undefined) return true; // not a browser
  try {
    return new URL(String(origin)).host.toLowerCase() === String(req.headers.host ?? '').toLowerCase();
  } catch {
    return false; // "null" and anything else that is not an origin
  }
}

/**
 * @param {{ corsOrigins?: string[], allowedHosts?: string[] }} [options]
 * @returns {import('express').RequestHandler}
 */
export function browserGuard({ corsOrigins = [], allowedHosts = [] } = {}) {
  const allowed = new Set(allowedHosts.map((h) => h.toLowerCase()));
  const corsHandler = corsOrigins.length > 0 ? cors({ origin: corsOrigins }) : null;

  return (req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');

    if (allowed.size > 0 && !allowed.has(hostName(req.headers.host))) {
      return res.status(421).json({ error: 'Misdirected request' });
    }
    if (!SAFE_METHODS.has(req.method) && !isSameOrigin(req)) {
      return res.status(403).json({ error: 'Cross-origin request refused' });
    }
    if (corsHandler) return corsHandler(req, res, next);
    next();
  };
}
