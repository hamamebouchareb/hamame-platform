import { NextResponse, type NextRequest } from "next/server";

// The `/api` rewrite makes every request reach Railway from Vercel's address, so
// the API cannot tell students apart by IP. This forwards the real client IP (set
// by Vercel, not by the browser) with a shared secret proving it came from here.
// Without PROXY_SHARED_SECRET it does nothing and the API uses the connection IP.
export function proxy(request: NextRequest) {
  const secret = process.env.PROXY_SHARED_SECRET?.trim();
  const clientIp =
    request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (!secret || !clientIp) return NextResponse.next();

  const headers = new Headers(request.headers);
  headers.set("x-proxy-secret", secret);
  headers.set("x-client-ip", clientIp);
  return NextResponse.next({ request: { headers } });
}

// Auth routes only: they are the ones limited by IP. Everything behind a login is
// limited per user, so other API calls (and large uploads) skip this step.
export const config = { matcher: "/api/auth/:path*" };
