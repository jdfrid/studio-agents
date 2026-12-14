import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  registerVendorMonitorRoutes,
  resetVendorMonitorRateLimit,
  vendorMonitorAuthorized
} from "./vendorMonitor.js";

const TOKEN = "vendor-monitor-test-token-0123456789";

afterEach(() => {
  delete process.env.VENDOR_MONITOR_TOKEN;
  resetVendorMonitorRateLimit();
});

describe("vendorMonitorAuthorized", () => {
  it("stays closed when the env token is missing or short", () => {
    expect(vendorMonitorAuthorized(`Bearer ${TOKEN}`, {})).toBe(false);
    expect(vendorMonitorAuthorized(`Bearer ${TOKEN}`, { VENDOR_MONITOR_TOKEN: "short-token" })).toBe(false);
  });

  it("accepts only the configured bearer token", () => {
    const env = { VENDOR_MONITOR_TOKEN: TOKEN };
    expect(vendorMonitorAuthorized(`Bearer ${TOKEN}`, env)).toBe(true);
    expect(vendorMonitorAuthorized(`bearer ${TOKEN}`, env)).toBe(true);
    expect(vendorMonitorAuthorized(`Bearer ${TOKEN}x`, env)).toBe(false);
    expect(vendorMonitorAuthorized("Bearer wrong-token-value-0123456789", env)).toBe(false);
    expect(vendorMonitorAuthorized(undefined, env)).toBe(false);
    expect(vendorMonitorAuthorized(`Token ${TOKEN}`, env)).toBe(false);
  });
});

describe("GET /vendor-monitor/status", () => {
  async function app(load = vi.fn(async () => ({ ok: true, vendors: [] }))) {
    const server = Fastify();
    await registerVendorMonitorRoutes(server, load);
    await server.ready();
    return { server, load };
  }

  it("does not call the status loader without the token", async () => {
    process.env.VENDOR_MONITOR_TOKEN = TOKEN;
    const { server, load } = await app();
    const response = await server.inject({ method: "GET", url: "/vendor-monitor/status" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    expect(load).not.toHaveBeenCalled();
    await server.close();
  });

  it("returns the status payload and forwards a live refresh", async () => {
    process.env.VENDOR_MONITOR_TOKEN = TOKEN;
    const { server, load } = await app();
    const cached = await server.inject({
      method: "GET",
      url: "/vendor-monitor/status",
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    const live = await server.inject({
      method: "GET",
      url: "/vendor-monitor/status?live=1",
      headers: { authorization: `Bearer ${TOKEN}` }
    });
    expect(cached.statusCode).toBe(200);
    expect(cached.json()).toEqual({ ok: true, vendors: [] });
    expect(load).toHaveBeenNthCalledWith(1, { live: false });
    expect(live.statusCode).toBe(200);
    expect(load).toHaveBeenNthCalledWith(2, { live: true });
    await server.close();
  });

  it("rate limits a burst from one address", async () => {
    process.env.VENDOR_MONITOR_TOKEN = TOKEN;
    const { server, load } = await app();
    let limited = 0;
    for (let i = 0; i < 35; i += 1) {
      const response = await server.inject({
        method: "GET",
        url: "/vendor-monitor/status",
        headers: { authorization: `Bearer ${TOKEN}` }
      });
      if (response.statusCode === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
    expect(load.mock.calls.length).toBeLessThanOrEqual(30);
    await server.close();
  });
});
