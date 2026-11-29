import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

process.env["PORT"] = "0";
process.env["NODE_ENV"] = "production";
process.env["GH_WEBHOOK_IP_RATE_LIMIT"] = "40";
process.env["GH_CE_WEBHOOK_SECRET"] = "webhook-test-secret";
delete process.env["GH_CE_API_TOKEN"];

const { server } = await import("../src/index.js");
if (!server.listening) {
  await new Promise<void>((resolve) => server.once("listening", resolve));
}
const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
after(() => new Promise<void>((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
}));

async function request(path: string, method = "GET", authorization?: string, body?: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(authorization ? { Authorization: authorization } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body,
  });
}

describe("REST API security", () => {
  it("fails closed with an unset or blank token outside development and test", async () => {
    for (const environment of ["production", "staging", ""]) {
      process.env["NODE_ENV"] = environment;
      for (const token of ["", "  "]) {
        process.env["GH_CE_API_TOKEN"] = token;
        assert.equal((await request("/api/dial/org/repo")).status, 401);
        assert.equal((await request("/api/handoffs")).status, 401);
      }
    }
    delete process.env["GH_CE_API_TOKEN"];
    assert.equal((await request("/api/dial/org/repo")).status, 401);
  });

  it("only allows tokenless access in explicit development and test environments", async () => {
    for (const environment of ["development", "test"]) {
      process.env["NODE_ENV"] = environment;
      assert.equal((await request("/api/dial/org/repo")).status, 200);
      assert.equal((await request("/api/handoffs")).status, 200);
    }
  });

  it("protects reads and writes and rejects missing, malformed, and incorrect credentials", async () => {
    process.env["NODE_ENV"] = "production";
    process.env["GH_CE_API_TOKEN"] = "example-test-value";
    for (const [path, method] of [
      ["/api/dial/org/repo", "GET"],
      ["/api/dial/org/repo", "POST"],
      ["/api/handoffs", "GET"],
      ["/api/handoffs", "POST"],
      ["/api/handoffs/id/accept", "POST"],
      ["/api/handoffs/id/complete", "POST"],
      ["/api/handoffs/id/context", "POST"],
    ]) {
      assert.equal((await request(path!, method!, undefined, method === "POST" ? "{" : undefined)).status, 401);
    }
    assert.equal((await request("/api/dial/org/repo", "GET", "Basic abc")).status, 401);
    assert.equal((await request("/api/dial/org/repo", "GET", "Bearer")).status, 401);
    assert.equal((await request("/api/dial/org/repo", "GET", ["Bearer", "wrong"].join(" "))).status, 403);
    assert.equal((await request("/api/dial/org/repo", "GET", ["Bearer", "x".repeat("example-test-value".length)].join(" "))).status, 403);
    const duplicateStatus = await new Promise<number | undefined>((resolve, reject) => {
      const req = http.request(`${baseUrl}/api/dial/org/repo`, {
        headers: ["Host", new URL(baseUrl).host, "Authorization", ["Bearer", "example-test-value"].join(" "), "Authorization", ["Bearer", "wrong"].join(" ")],
      }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(duplicateStatus, 401);
    process.env["NODE_ENV"] = "development";
    assert.equal((await request("/api/handoffs")).status, 401);
  });

  it("accepts a valid token for both routers and permits writes", async () => {
    process.env["NODE_ENV"] = "production";
    const auth = ["Bearer", "example-test-value"].join(" ");
    const response = await request("/api/dial/org/repo", "POST", auth, JSON.stringify({
      dialLevel: 3,
      updatedBy: "test",
    }));
    assert.equal(response.status, 200);
    assert.equal(((await request("/api/dial/org/repo", "GET", auth)).status), 200);
    assert.equal((await request("/api/handoffs", "GET", auth)).status, 200);
    assert.equal((await request("/api/handoffs", "POST", auth, JSON.stringify({ task: "test" }))).status, 201);
  });

  it("limits unsuccessful and successful REST requests without affecting webhook or health", async () => {
    let response: Response | undefined;
    for (let i = 0; i < 41; i++) {
      response = await request(i % 2 ? "/api/handoffs" : "/api/dial/org/repo", "GET", ["Bearer", "wrong"].join(" "));
      if (response.status === 429) break;
    }
    assert.equal(response?.status, 429);
    assert.equal((await request("/api/handoffs", "GET", ["Bearer", "example-test-value"].join(" "))).status, 429);
    assert.equal((await request("/health")).status, 200);
    assert.equal((await request("/api/webhook", "POST", undefined, "{}")).status, 401);
    const body = "{}";
    const signature = "sha256=" + createHmac("sha256", "webhook-test-secret").update(body).digest("hex");
    const webhook = await fetch(`${baseUrl}/api/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-GitHub-Event": "ping", "X-Hub-Signature-256": signature },
      body,
    });
    assert.equal(webhook.status, 200);
  });
});
