// Which server to use. Pure functions, so they can be tested without a phone (npm run test:app).
import type { Server } from './api';

// Latency is what this phone measured through that server's tunnel on an earlier connection.
// Unmeasured servers get a middling value so they are neither favoured nor written off.
const UNKNOWN_LATENCY_MS = 200;
const UNKNOWN_LOAD_PCT = 50;

export function score(s: Server, latency: Record<string, number>) {
  return (s.loadPct ?? UNKNOWN_LOAD_PCT) + (latency[s.id] ?? UNKNOWN_LATENCY_MS) / 5;
}

// Servers that can take a connection from this customer, best first. Dedicated servers only appear in the
// list at all when they are assigned to the account. The API still makes the final access decision.
export function rankServers(servers: Server[], paid: boolean, latency: Record<string, number> = {}) {
  return servers
    .filter((s) => s.status === 'AVAILABLE' && (paid || !s.vip || s.tier === 'dedicated'))
    .sort((a, b) => score(a, latency) - score(b, latency));
}

// The order to try when the customer presses Connect: their choice first unless it is known to be down.
export function connectOrder(servers: Server[], selectedId: string, paid: boolean, latency: Record<string, number> = {}, tries = 3) {
  const chosen = servers.find((s) => s.id === selectedId);
  const down = !chosen || chosen.status === 'OFFLINE' || chosen.status === 'MAINTENANCE';
  const others = rankServers(servers, paid, latency).map((s) => s.id).filter((id) => id !== selectedId);
  const order = down && others.length ? others : [selectedId, ...others];
  return order.slice(0, tries);
}
