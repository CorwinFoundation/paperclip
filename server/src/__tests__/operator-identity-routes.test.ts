import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { operatorIdentityRoutes } from "../routes/operator-identity.js";

const companyId = "11111111-1111-4111-8111-111111111111";
const connectionId = "22222222-2222-4222-8222-222222222222";
const requestId = "33333333-3333-4333-8333-333333333333";
const base = `/companies/${companyId}/operator-connections/${connectionId}/identity-requests`;
const result = { requestId, hostname: "TEST-PC", os: "windows", currentUser: "TEST\\operator", userSid: "S-1-5-21-1-2-3-1001", windowsSessionId: 2, logonId: "0x1234" };
function fixture(actor: object = { type: "agent", companyId, agentId: "requester", source: "agent_key" }, provisioned = true) {
  const service = { request: vi.fn().mockResolvedValue({ requestId }), claim: vi.fn().mockResolvedValue({ requestId, operation: "identity.v1" }), complete: vi.fn().mockResolvedValue({ requestId }) };
  const log = vi.fn().mockResolvedValue(undefined);
  const resolve = vi.fn().mockResolvedValue(provisioned ? {
    binding: { companyId, connectionId, transportActorId: "transport", requiredHostname: result.hostname, requiredUserSid: result.userSid, requiredWindowsSessionId: 2, requiredLogonId: "0x1234" },
    requesterAgentIds: ["requester"],
  } : null);
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.actor = actor as typeof req.actor; next(); });
  app.use(operatorIdentityRoutes({} as Db, resolve, service, log));
  app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.sendStatus(err.status ?? 400); });
  return { app, service, log, resolve };
}
describe("operator identity routes", () => {
  it.each([
    [{ type: "none" }, 401],
    [{ type: "board", source: "local_implicit" }, 403],
    [{ type: "agent", companyId: "other", agentId: "requester" }, 403],
    [{ type: "agent", companyId, agentId: "stranger" }, 403],
  ])("rejects unauthorized requester %j", async (actor, status) => {
    const f = fixture(actor);
    expect((await request(f.app).post(base).send({})).status).toBe(status);
    expect(f.service.request).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });
  it("fails closed without provisioning", async () => {
    const f = fixture(undefined, false);
    expect((await request(f.app).post(base).send({})).status).toBe(404);
    expect(f.service.request).not.toHaveBeenCalled();
  });
  it("fails closed when the application has no connection resolver", async () => {
    const app = express();
    app.use(express.json(), (req, _res, next) => {
      req.actor = { type: "agent", companyId, agentId: "requester", source: "agent_key" };
      next();
    });
    app.use("/api", operatorIdentityRoutes({} as Db));
    app.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.sendStatus(err.status ?? 500);
    });
    expect((await request(app).post(`/api${base}`).send({})).status).toBe(404);
  });
  it.each(["companyId", "connectionId"])("rejects a provisioned binding with a mismatched %s", async field => {
    const f = fixture();
    const connection = await f.resolve();
    connection.binding[field as "companyId" | "connectionId"] = requestId;
    f.resolve.mockResolvedValue(connection);
    expect((await request(f.app).post(base).send({})).status).toBe(403);
    expect(f.service.request).not.toHaveBeenCalled();
    expect(f.log).not.toHaveBeenCalled();
  });
  it("creates a scoped request and records only connection metadata", async () => {
    const f = fixture();
    const body = { operation: "identity.v1", requestId, expiresAt: new Date(Date.now() + 30000).toISOString() };
    expect((await request(f.app).post(base).send(body)).status).toBe(201);
    expect(f.service.request).toHaveBeenCalledWith({ companyId, connectionId, transportActorId: "transport" }, "requester", body);
    expect(f.log).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "operator_identity.request", entityId: requestId, details: { connectionId } }));
  });
  it.each(["claim", "complete"])("forbids requester from acting as transport for %s", async operation => {
    const f = fixture();
    expect((await request(f.app).post(`${base}/${requestId}/${operation}`).send(operation === "claim" ? {} : result)).status).toBe(403);
    expect(f.service[operation as "claim" | "complete"]).not.toHaveBeenCalled();
  });
  it("allows only empty claim bodies and exact request ids", async () => {
    const f = fixture({ type: "agent", companyId, agentId: "transport", source: "agent_key" });
    expect((await request(f.app).post(`${base}/${requestId}/claim`).send({ command: "whoami" })).status).toBe(400);
    expect(f.service.claim).not.toHaveBeenCalled();
    expect((await request(f.app).post(`${base}/${requestId}/claim`).send({})).status).toBe(200);
    expect(f.service.claim).toHaveBeenCalledWith({ companyId, connectionId, transportActorId: "transport" }, requestId);
  });
  it("rejects mismatched results and logs completion without identity fields", async () => {
    const f = fixture({ type: "agent", companyId, agentId: "transport", source: "agent_key" });
    expect((await request(f.app).post(`${base}/${connectionId}/complete`).send(result)).status).toBe(403);
    expect(f.service.complete).not.toHaveBeenCalled();
    expect((await request(f.app).post(`${base}/${requestId}/complete`).send(result)).status).toBe(200);
    expect(f.log).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "operator_identity.complete", details: { connectionId } }));
    expect(JSON.stringify(f.log.mock.calls)).not.toContain(result.userSid);
  });
});
