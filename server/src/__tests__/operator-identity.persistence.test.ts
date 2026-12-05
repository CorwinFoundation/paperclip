import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { startEmbeddedPostgresTestDatabase } from "../../../packages/db/src/test-embedded-postgres.js";
import { operatorIdentityService } from "../services/operator-identity.js";
import type { Db } from "@paperclipai/db";

let cleanup: (() => Promise<void>) | undefined;
let client: ReturnType<typeof postgres> | undefined;
afterAll(async () => { await client?.end(); await cleanup?.(); });

it("persists single-use claims and leaves competing rows unchanged across service restoration", async () => {
  const database = await startEmbeddedPostgresTestDatabase("paperclip-identity-proof-");
  cleanup = database.cleanup;
  client = postgres(database.connectionString, { max: 4, onnotice: () => {} });
  const db = drizzle(client) as unknown as Db;
  const companyId = randomUUID();
  await client`insert into companies (id, name, issue_prefix) values (${companyId}, 'identity fixture', 'IDENTITY')`;
  const scope = { companyId, connectionId: "fixture-connection", transportActorId: "fixture-actor" };
  const service = operatorIdentityService(db);
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  for (const requestId of ids) await service.request(scope, "fixture-requester", {
    operation: "identity.v1", requestId, expiresAt: new Date(Date.now() + 55_000).toISOString(),
  });
  const before = await client`select * from operator_identity_requests where id = ${ids[1]}`;
  const claims = await Promise.allSettled([service.claim(scope, ids[0]), service.claim(scope, ids[0])]);
  expect(claims.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect(claims.filter((r) => r.status === "rejected")).toHaveLength(1);
  await expect(service.claim({ ...scope, companyId: randomUUID() }, ids[1])).rejects.toMatchObject({ status: 409 });
  await expect(service.claim({ ...scope, connectionId: "other" }, ids[1])).rejects.toMatchObject({ status: 409 });
  await expect(service.claim({ ...scope, transportActorId: "other" }, ids[1])).rejects.toMatchObject({ status: 409 });
  // Expiry is controlled in this disposable fixture, without wall-clock sleeps.
  await client`update operator_identity_requests set expires_at = now() - interval '1 second' where id = ${ids[2]}`;
  await expect(service.claim(scope, ids[2])).rejects.toMatchObject({ status: 409 });
  const restored = operatorIdentityService(db);
  await expect(restored.claim(scope, ids[0])).rejects.toMatchObject({ status: 409 });
  const result = { requestId: ids[0], hostname: "TEST-PC", os: "windows", currentUser: "TEST\\operator", userSid: "S-1-5-21-1-2-3-1001", windowsSessionId: 2, logonId: "0x1234" };
  const binding = { ...scope, requiredHostname: result.hostname, requiredUserSid: result.userSid, requiredWindowsSessionId: 2, requiredLogonId: "0x1234" };
  await restored.complete(scope, binding, result);
  await expect(restored.complete(scope, binding, result)).rejects.toMatchObject({ status: 409 });
  await restored.claim(scope, ids[3]);
  await client`update operator_identity_requests set expires_at = now() - interval '1 second' where id = ${ids[3]}`;
  await expect(restored.complete(scope, binding, { ...result, requestId: ids[3] })).rejects.toMatchObject({ status: 409 });
  const expired = await client`select state, result from operator_identity_requests where id = ${ids[3]}`;
  expect(expired[0]).toEqual({ state: "claimed", result: null });
  const completed = await client`select state, result from operator_identity_requests where id = ${ids[0]}`;
  expect(completed[0]).toEqual({ state: "completed", result });
  expect(await client`select * from operator_identity_requests where id = ${ids[1]}`).toEqual(before);
}, 60_000);
