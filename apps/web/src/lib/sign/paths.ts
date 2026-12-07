/**
 * Workbase Sign: where it lives (7 Dec 2026).
 *
 * A Workbase-family product (same accounts as Workbase, Meet, Book and Forms) served by this
 * same app, exactly like Forms:
 *   - On its own address (NEXT_PUBLIC_SIGN_URL, e.g. https://sign.workbasecore.com) the proxy
 *     rewrites every page to /sign/*, so visitors see sign.workbasecore.com, not /sign.
 *   - On the app address the same page lives under /sign (app.workbasecore.com/sign).
 */
export const SIGN_NAME = "Workbase Sign";

/** The configured address, cleaned up. A broken value is ignored so it can never take the site down. */
const signUrl = () => cleanUrl(process.env.NEXT_PUBLIC_SIGN_URL);
function cleanUrl(raw: string | undefined) {
  const v = (raw || "").trim().replace(/\/+$/, "");
  if (!v) return "";
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    return `${u.protocol}//${u.host}`;
  } catch {
    return "";
  }
}

/** Is this request host the Sign address? (Also anything starting with "sign.".) */
export function isSignHost(host: string | null | undefined) {
  if (!host) return false;
  const h = host.toLowerCase().split(":")[0];
  const configured = signUrl() ? new URL(signUrl()).hostname.toLowerCase() : "";
  return Boolean((configured && h === configured) || h.startsWith("sign."));
}

/** Path prefix for Sign pages on this host: "" on the Sign address, "/sign" elsewhere. */
export const signBase = (host: string | null | undefined) => (isSignHost(host) ? "" : "/sign");

/** Paths that stay as they are on the Sign address (login, APIs, the PDF worker, shared pages). */
export const SIGN_PASSTHROUGH =
  /^\/(sign(\/|$)|forms(\/|$)|book(\/|$)|meet(\/|$)|api\/|auth\/|login|signup|forgot-password|reset-password|_next\/|manifest|sw\.js|icon|apple-icon|favicon|pdf\.worker|privacy|terms|what-we-track)/;
