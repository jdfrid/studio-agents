import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

const MIN_TOKEN_LENGTH = 24;
const MAX_TOKEN_LENGTH = 256;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

const hits = new Map<string, { count: number; resetAt: number }>();

/** Test hook. Production never needs to clear this. */
export function resetVendorMonitorRateLimit(): void {
  hits.clear();
}

/**
 * Accepts the phone's bearer token.
 * A missing, short, or wrong token is the same result, so the route stays closed
 * until VENDOR_MONITOR_TOKEN is a long random secret.
 */
export function vendorMonitorAuthorized(
  authorization: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  const expected = env.VENDOR_MONITOR_TOKEN?.trim() ?? "";
  const expectedBuf = Buffer.from(expected);
  if (expected.length < MIN_TOKEN_LENGTH || expected.length > MAX_TOKEN_LENGTH) {
    if (expectedBuf.length > 0) timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? "");
  const presented = match?.[1] ?? "";
  if (
    presented.length < MIN_TOKEN_LENGTH ||
    presented.length > MAX_TOKEN_LENGTH ||
    presented.length !== expected.length
  ) {
    timingSafeEqual(expectedBuf, expectedBuf);
    return false;
  }
  return timingSafeEqual(expectedBuf, Buffer.from(presented));
}

function allowIp(ip: string): boolean {
  const now = Date.now();
  const current = hits.get(ip);
  if (!current || current.resetAt <= now) {
    hits.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  current.count += 1;
  return current.count <= RATE_LIMIT;
}

async function loadServiceStatus(options: { live?: boolean }): Promise<unknown> {
  const { getAdminServiceStatus } = await import("./serviceStatus.js");
  return getAdminServiceStatus(options);
}

/**
 * Read-only vendor status for the sideloaded phone app.
 * This is not the admin session. A bearer token opens only this route.
 */
export async function registerVendorMonitorRoutes(
  app: FastifyInstance,
  load: (options: { live?: boolean }) => Promise<unknown> = loadServiceStatus
): Promise<void> {
  app.get("/vendor-monitor/status", async (request, reply) => {
    if (!allowIp(request.ip)) {
      reply.header("retry-after", "60");
      return reply.code(429).send({ error: "rate_limited" });
    }
    if (!vendorMonitorAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const query = z.object({ live: z.enum(["1", "true"]).optional() }).parse(request.query ?? {});
    return load({ live: query.live === "1" || query.live === "true" });
  });
}
