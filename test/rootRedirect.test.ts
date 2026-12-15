import { describe, expect, it } from "vitest";

import { createApp } from "../src/httpApp.js";

/**
 * Node P2-N309: the bare address — `GET /` — answers a redirect to
 * `/view` whose `Location` names no scheme and no host, so the same
 * route key serves the owner's domain and the execute-api address
 * alike (the root `ApiMapping` carries no path key). Built on
 * `createApp()` with no options, the same as
 * test/routeGatewayCoverage.test.ts.
 */

describe("GET / (node P2-N309)", () => {
  it("answers 302 with a host-relative Location of /view", async () => {
    const app = createApp();
    const res = await app.request("/");
    expect(res.status).toBe(302);
    const location = res.headers.get("Location");
    expect(location).toBe("/view");
    expect(location).not.toMatch(/^https?:/);
    expect(location).not.toMatch(/^\/\//);
  });

  it("carries the request's own query string over unchanged", async () => {
    const app = createApp();
    const res = await app.request("/?ref=abc");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/view?ref=abc");
  });

  it("sets no Set-Cookie header", async () => {
    const app = createApp();
    const res = await app.request("/");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });

  it("sets no Set-Cookie header with a query string either", async () => {
    const app = createApp();
    const res = await app.request("/?ref=abc");
    expect(res.headers.get("Set-Cookie")).toBeNull();
  });
});
