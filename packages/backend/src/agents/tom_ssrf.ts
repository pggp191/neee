/**
 * Tom SSRF. Workflow: W9. Owner: Fastify/TS (not an LLM).
 * Guard before the request and after every redirect / Chrome navigation.
 */
import { lookup } from 'node:dns/promises';

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return (((nums[0] << 24) >>> 0) + (nums[1] << 16) + (nums[2] << 8) + nums[3]) >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const inRange = (start: string, prefix: number) => {
    const base = ipv4ToInt(start);
    if (base === null) return true;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (n & mask) === (base & mask);
  };
  return (
    inRange('0.0.0.0', 8) ||
    inRange('127.0.0.0', 8) ||
    inRange('10.0.0.0', 8) ||
    inRange('172.16.0.0', 12) ||
    inRange('192.168.0.0', 16) ||
    inRange('169.254.0.0', 16) ||
    inRange('100.64.0.0', 10) ||
    inRange('198.18.0.0', 15) ||
    inRange('224.0.0.0', 4) ||
    inRange('240.0.0.0', 4) ||
    ip === '255.255.255.255'
  );
}

function isBlockedAddress(address: string, family: number): boolean {
  if (family === 4) return isBlockedIpv4(address);
  const addr = address.toLowerCase();
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedIpv4(mapped[1]);
  if (addr === '::1' || addr === '::') return true;
  if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe80') || addr.startsWith('ff')) {
    return true;
  }
  return false;
}

export async function assertTomSafeUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Invalid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('Only http(s) URLs are allowed');
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Loopback host is not allowed');
  }
  if (ipv4ToInt(host) !== null && isBlockedIpv4(host)) {
    throw new Error('Private IP is not allowed');
  }
  if (host.includes(':')) {
    const v6 = host.replace(/^\[/, '').replace(/\]$/, '');
    if (isBlockedAddress(v6, 6)) {
      throw new Error('IPv6 unique-local / loopback is not allowed');
    }
  }
  const resolved = await lookup(host, { all: true, verbatim: true });
  if (resolved.length === 0) {
    throw new Error('Host did not resolve');
  }
  for (const rec of resolved) {
    if (isBlockedAddress(rec.address, rec.family)) {
      throw new Error('Resolved address is private');
    }
  }
  return url;
}
