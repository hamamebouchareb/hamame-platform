import { lookup } from "dns/promises";
import { isIP } from "net";

const BLOCKED_HOSTNAMES = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".arpa"];

/**
 * Checks whether an IPv4 or IPv6 address belongs to a loopback, private,
 * link-local, CGNAT, multicast, or otherwise non-public range.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.toLowerCase().replace(/^\[|\]$/g, "");
  const version = isIP(ip);
  if (version === 0) return true;

  if (version === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8 ("this" network)
    if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 0 && parts[2] === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
    if (a === 198 && b === 51 && parts[2] === 100) return true; // 198.51.100.0/24
    if (a === 203 && b === 0 && parts[2] === 113) return true; // 203.0.113.0/24
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    return isPrivateOrReservedIp(ip.slice(7));
  }
  // Unique local addresses (fc00::/7) and link-local (fe80::/10) and multicast (ff00::/8)
  if (/^(fc|fd|fe[89ab]|ff)/i.test(ip)) return true;
  return false;
}

/**
 * Validates that a Web Push subscription endpoint is a public HTTPS URL
 * (blocking http:, embedded credentials, non-443 ports, IP literals, and
 * internal/local hostnames to prevent SSRF).
 */
export function isSafePushEndpoint(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }

  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!host || !host.includes(".")) return false;
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  if (isIP(host) !== 0) return false;

  return true;
}

/**
 * Defense-in-depth check immediately before outbound webpush.sendNotification:
 * re-verifies URL syntax and rejects any hostname that resolves to a private,
 * loopback, or link-local IP (mitigating DNS rebinding).
 */
export async function canSendToPushEndpoint(rawUrl: string): Promise<boolean> {
  if (!isSafePushEndpoint(rawUrl)) return false;
  const host = new URL(rawUrl).hostname.toLowerCase().replace(/\.+$/, "");
  try {
    const records = await lookup(host, { all: true });
    if (records.length === 0) return false;
    return records.every((record) => !isPrivateOrReservedIp(record.address));
  } catch {
    return false;
  }
}
