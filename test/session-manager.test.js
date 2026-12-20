import { describe, it, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAnyListStandIn } from "./anylist-stand-in.js";

const waitFor = async (condition) => {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe("session manager", () => {
  let getOrCreateSession, evictSession, IDLE_TIMEOUT_MS;
  let standIn;

  before(async () => {
    standIn = await startAnyListStandIn();
    process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), "anylist-mcp-test-"));
    // anylist-js saves its tokens in the home directory.
    process.env.HOME = mkdtempSync(path.join(tmpdir(), "anylist-mcp-home-"));
    process.env.SERVER_SECRET_KEY = "00".repeat(32);
    const db = await import("../src/http/db.js");
    db.createUser({ id: "user-a", email: "a@example.com" });
    db.upsertAnyListCredentials("user-a", { username: "a@example.com", password: "pw", defaultListName: "Groceries" });
    ({ getOrCreateSession, evictSession, IDLE_TIMEOUT_MS } = await import("../src/http/session-manager.js"));
  });

  after(async () => {
    await standIn.close();
    (await import("../src/http/db.js")).getDb().close();
    rmSync(process.env.DATA_DIR, { recursive: true, force: true });
    rmSync(process.env.HOME, { recursive: true, force: true });
  });

  it("closes the websocket when a session is evicted", async () => {
    const client = await getOrCreateSession("user-a");
    await client.login();
    await waitFor(() => standIn.openSockets() === 1);

    evictSession("user-a");
    await waitFor(() => standIn.openSockets() === 0);

    assert.equal(standIn.openSockets(), 0);
    assert.notEqual(await getOrCreateSession("user-a"), client);
    evictSession("user-a");
  });

  it("refuses a new sign-in on an evicted session", async () => {
    const client = await getOrCreateSession("user-a");
    evictSession("user-a");
    // A websocket opened now would have nothing left to close it.
    await assert.rejects(client.login(), /closed/);
    assert.equal(standIn.openSockets(), 0);
  });

  it("closes the client when the idle timeout fires", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    let client;
    try {
      client = await getOrCreateSession("user-a");
      mock.timers.tick(IDLE_TIMEOUT_MS);
    } finally {
      mock.timers.reset();
    }
    await assert.rejects(client.login(), /closed/);
    assert.notEqual(await getOrCreateSession("user-a"), client);
    evictSession("user-a");
  });

  it("evicts a client that never connected without error", async () => {
    await getOrCreateSession("user-a");
    assert.doesNotThrow(() => evictSession("user-a"));
  });

  it("ignores eviction of an unknown user", () => {
    assert.doesNotThrow(() => evictSession("nobody"));
  });
});
