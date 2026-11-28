// local-only.ts — Reject requests that don't come from Mission Control itself.
//
// Mission Control runs on the developer's machine and some routes write to it
// (recipes are saved in ~/.artemis/recipes and can name any image to run).
// Without this guard, any website open in the same browser could send a
// "simple" cross-site POST that the route would happily parse.
//
// A request is allowed when:
//   - the Host header is a loopback name (blocks DNS-rebinding attacks), and
//   - the browser did not mark it cross-site / same-site (Sec-Fetch-Site), and
//   - any Origin header is a loopback origin, and
//   - a body-carrying request declares Content-Type: application/json
//     (a cross-site form or no-cors fetch can't send that without a preflight).
//
// Requests without browser headers (curl, scripts on this machine) are allowed.

import { NextResponse } from "next/server";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopbackHost(host: string | null): boolean {
  if (!host) return true;
  try {
    return LOOPBACK_HOSTNAMES.has(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

function forbidden(reason: string) {
  return NextResponse.json({ error: `Forbidden: ${reason}` }, { status: 403 });
}

/** Returns a 403 response to send back, or null when the request may proceed. */
export function rejectNonLocal(req: Request): Response | null {
  if (!isLoopbackHost(req.headers.get("host"))) return forbidden("Mission Control only answers on localhost");

  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return forbidden("cross-site request blocked");

  const origin = req.headers.get("origin");
  if (origin) {
    let host: string | null = null;
    try { host = new URL(origin).host; } catch { /* "null" or malformed */ }
    if (!host || !isLoopbackHost(host)) return forbidden("cross-origin request blocked");
  }

  if (req.method === "POST" || req.method === "PUT" || req.method === "PATCH") {
    const type = req.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("application/json")) return forbidden("expected application/json");
  }
  return null;
}
