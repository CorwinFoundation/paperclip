import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { Server } from "node:http";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import express from "express";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { agents, heartbeatRuns, type Db } from "@paperclipai/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalAgentJwt } from "../agent-auth-jwt.js";
import { runningProcesses } from "../adapters/utils.js";
import { actorMiddleware } from "../middleware/auth.js";
import { localAgentWriteGuard, parseLocalTrustedBoardUids } from "../middleware/local-agent-write-guard.js";
import { getActorInfo } from "../routes/authz.js";

const companyId = "00000000-0000-4000-8000-000000000001";
const agentId = "00000000-0000-4000-8000-000000000002";
const otherAgentId = "00000000-0000-4000-8000-000000000003";
const runId = "00000000-0000-4000-8000-000000000004";

function fixtureDb() {
  const dialect = new PgDialect();
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: async (query: SQL) => {
          const params = dialect.sqlToQuery(query).params;
          if (table === agents && [agentId, otherAgentId].includes(String(params[0]))) {
            return [{ companyId, status: "idle" }];
          }
          if (table === heartbeatRuns && params.join(",") === [runId, companyId, agentId].join(",")) {
            return [{ id: runId }];
          }
          return [];
        },
      }),
    }),
  } as unknown as Db;
}

function track(child: ChildProcess) {
  runningProcesses.set(runId, { child, graceSec: 0, processGroupId: null });
}

async function output(child: ChildProcess) {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const [code] = await once(child, "close");
  expect(code, stderr).toBe(0);
  return JSON.parse(stdout);
}

describe.skipIf(process.platform !== "linux")("local-trusted API write provenance", () => {
  let server: Server | undefined;
  const writes: Array<{ authorAgentId: string | null; authorUserId: string | null }> = [];

  beforeEach(() => {
    vi.stubEnv("PAPERCLIP_AGENT_JWT_SECRET", "test-key-used-only-for-local-provenance-tests");
    writes.length = 0;
  });

  afterEach(async () => {
    runningProcesses.delete(runId);
    vi.unstubAllEnvs();
    if (server) {
      await new Promise<void>((resolve, reject) => server!.close((err) => err ? reject(err) : resolve()));
      server = undefined;
    }
  });

  async function start(trusted: ReadonlySet<number>) {
    const db = fixtureDb();
    const app = express();
    app.use(express.json());
    app.use(actorMiddleware(db, { deploymentMode: "local_trusted" }));
    app.use("/api", localAgentWriteGuard(db, trusted));
    app.get("/api/issues/TEST-1", (_req, res) => res.json({ id: "TEST-1" }));
    app.get("/api/agents/me", (req, res) => {
      if (req.actor.type === "agent") return res.json({ id: req.actor.agentId });
      return res.sendStatus(401);
    });
    app.post("/api/issues/TEST-1/comments", record);
    app.patch("/api/issues/TEST-1", record);

    function record(req: express.Request, res: express.Response) {
      const actor = getActorInfo(req);
      const write = {
        authorAgentId: actor.agentId,
        authorUserId: actor.actorType === "user" ? actor.actorId : null,
      };
      writes.push(write);
      res.json(write);
    }

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No test TCP address");
    return `http://127.0.0.1:${address.port}`;
  }

  function send(url: string, options: RequestInit) {
    return spawn(process.execPath, ["-e", `
      fetch(process.argv[1], JSON.parse(process.argv[2]))
        .then(async response => console.log(JSON.stringify({ status: response.status, body: await response.json() })))
        .catch(error => { console.error(error); process.exitCode = 1; });
    `, url, JSON.stringify(options)], { stdio: ["ignore", "pipe", "pipe"] });
  }

  it("requires distinct board and agent OS users when enabled", () => {
    expect(parseLocalTrustedBoardUids(undefined, "0.0.0.0")).toBeNull();
    expect(() => parseLocalTrustedBoardUids("0", "0.0.0.0")).toThrow("IPv4 loopback");
    expect(() => parseLocalTrustedBoardUids(String(process.getuid!()), "127.0.0.1")).toThrow("must exclude");
    expect(() => parseLocalTrustedBoardUids("0,board", "127.0.0.1")).toThrow("numeric OS user IDs");
  });

  it.each([
    ["bare", {}],
    ["claimed run and proxy metadata", { "X-Paperclip-Run-Id": runId, "X-Forwarded-For": "127.0.0.1" }],
    ["invalid bearer", { Authorization: "Bearer invalid" }],
  ])("returns 401 for an agent write with %s", async (_case, headers) => {
    const base = await start(new Set());
    const child = send(`${base}/api/issues/TEST-1/comments`, {
      method: "POST",
      headers,
    });
    track(child);
    expect(await output(child)).toMatchObject({ status: 401 });
    expect(writes).toHaveLength(0);
    expect(await output(send(`${base}/api/issues/TEST-1`, {}))).toMatchObject({ status: 200 });
  });

  it("attributes a checkpoint from the actual issue helper to its agent credential", async () => {
    const base = await start(new Set());
    const child = spawn("bash", [
      fileURLToPath(new URL("../../../scripts/paperclip-issue-update.sh", import.meta.url)), "--issue-id", "TEST-1", "--comment", "Checkpoint",
    ], {
      env: {
        ...process.env,
        PAPERCLIP_API_URL: base,
        PAPERCLIP_API_KEY: createLocalAgentJwt(agentId, companyId, "codex_local", runId)!,
        PAPERCLIP_AGENT_ID: agentId,
        PAPERCLIP_RUN_ID: runId,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    track(child);
    expect(await output(child)).toEqual({ authorUserId: null, authorAgentId: agentId });
    expect(writes).toEqual([{ authorUserId: null, authorAgentId: agentId }]);
  });

  it("rejects another agent's credential even when it names the same run", async () => {
    const base = await start(new Set());
    const token = createLocalAgentJwt(otherAgentId, companyId, "codex_local", runId)!;
    const child = send(`${base}/api/issues/TEST-1/comments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "X-Paperclip-Run-Id": runId },
    });
    track(child);
    expect(await output(child)).toMatchObject({ status: 401 });
    expect(writes).toHaveLength(0);
  });

  it("rejects a valid run token when the connection belongs to another process", async () => {
    const base = await start(new Set());
    const different = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "ignore"] });
    track(different);
    try {
      const token = createLocalAgentJwt(agentId, companyId, "codex_local", runId)!;
      const child = send(`${base}/api/issues/TEST-1/comments`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(await output(child)).toMatchObject({ status: 401 });
      expect(writes).toHaveLength(0);
    } finally {
      const closed = once(different, "close");
      different.stdin?.end();
      await closed;
    }
  });

  it("preserves Founder attribution for an unchanged urllib request from the trusted bridge UID", async () => {
    // The test process represents the trusted OS user for this case.
    const base = await start(new Set([process.getuid!()]));
    const child = spawn("python3", ["-c", `
import sys
from urllib.request import Request, urlopen
req = Request(sys.argv[1], b'{"body":"Founder direction"}', {"Content-Type":"application/json"})
with urlopen(req, timeout=4) as res:
    print(res.read().decode())
`, `${base}/api/issues/TEST-1/comments`], { stdio: ["ignore", "pipe", "pipe"] });
    expect(await output(child)).toEqual({ authorUserId: "local-board", authorAgentId: null });
    expect(writes).toEqual([{ authorUserId: "local-board", authorAgentId: null }]);
  });
});
