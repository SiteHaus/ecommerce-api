import { isIP } from "node:net";

/**
 * SSRF guard for outbound webhook URLs (merchant-supplied, fetched by the
 * worker from inside the platform network).
 *
 * Used twice: at validation time (create/update endpoint) and again by the
 * worker at delivery time against every address the hostname resolves to.
 */

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0;
}

// [network, prefix length]
const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata (169.254.169.254)
  ["172.16.0.0", 12], // private (incl. default docker bridge networks)
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return BLOCKED_V4.some(([net, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) >>> 0 === (ipv4ToInt(net) & mask) >>> 0;
  });
}

/** Expands an IPv6 address (optionally with an embedded IPv4 tail) to 8 hextets. */
function ipv6ToHextets(ip: string): number[] | null {
  let addr = ip.split("%")[0]!.toLowerCase(); // drop zone id
  const tail: number[] = [];
  const lastColon = addr.lastIndexOf(":");
  const maybeV4 = addr.slice(lastColon + 1);
  if (maybeV4.includes(".")) {
    if (isIP(maybeV4) !== 4) return null;
    const n = ipv4ToInt(maybeV4);
    tail.push(n >>> 16, n & 0xffff);
    addr = addr.slice(0, lastColon) + ":0:0"; // placeholder, replaced below
  }
  const [head, rest] = addr.split("::");
  const parse = (s: string | undefined) => (s ? s.split(":").map((h) => parseInt(h, 16)) : []);
  const h = parse(head);
  const r = parse(rest);
  const groups =
    rest === undefined
      ? h
      : [...h, ...new Array(Math.max(0, 8 - h.length - r.length)).fill(0), ...r];
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g))) return null;
  if (tail.length) groups.splice(6, 2, ...tail);
  return groups;
}

function isBlockedIpv6(ip: string): boolean {
  const g = ipv6ToHextets(ip);
  if (!g) return true; // unparseable: fail closed
  const [a, b, c, d, e, f, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const embeddedV4 = `${g6 >>> 8}.${g6 & 0xff}.${g7 >>> 8}.${g7 & 0xff}`;

  if (g.every((x) => x === 0)) return true; // ::
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g6 === 0 && g7 === 1)
    return true; // ::1
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && (f === 0xffff || f === 0))
    return isBlockedIpv4(embeddedV4);
  // NAT64 64:ff9b::/96
  if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0)
    return isBlockedIpv4(embeddedV4);
  if ((a & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (incl. fd00:ec2::254)
  if ((a & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((a & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((a & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (a === 0x2001 && b === 0x0db8) return true; // 2001:db8::/32 documentation
  if (a === 0x2002) return isBlockedIpv4(`${b >>> 8}.${b & 0xff}.${c >>> 8}.${c & 0xff}`); // 6to4
  return false;
}

/** True when `ip` is loopback, private, link-local, metadata, multicast or reserved. */
export function isBlockedIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedIpv4(ip);
  if (family === 6) return isBlockedIpv6(ip);
  return true; // not an IP: fail closed
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan"];

/**
 * Returns a human-readable reason when `rawUrl` must not be used as a webhook
 * target, or null when it is acceptable. Checks scheme, credentials, and the
 * literal hostname (IP literals are range-checked; DNS is resolved separately
 * at delivery time).
 */
export function webhookUrlProblem(rawUrl: string, opts: { allowHttp: boolean }): string | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return "Invalid URL";
  }

  if (url.protocol !== "https:" && !(opts.allowHttp && url.protocol === "http:")) {
    return opts.allowHttp ? "Webhook URL must use http or https" : "Webhook URL must use https";
  }
  if (url.username || url.password) return "Webhook URL must not contain credentials";

  // WHATWG URL normalises decimal/hex/octal IPv4 forms to dotted quads and
  // wraps IPv6 literals in brackets.
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (!host) return "Webhook URL must have a host";

  if (isIP(host)) {
    return isBlockedIp(host) ? "Webhook URL must not point at a private or reserved address" : null;
  }

  if (
    host === "localhost" ||
    BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)) ||
    // Single-label names (e.g. "redis", "gateway", "postgres") resolve to
    // internal docker/compose services, never to a public endpoint.
    !host.includes(".")
  ) {
    return "Webhook URL must not point at an internal host";
  }

  return null;
}

/** http:// is accepted only when NODE_ENV is "development". */
export function webhookAllowHttp(): boolean {
  return typeof process !== "undefined" && process.env?.NODE_ENV === "development";
}
