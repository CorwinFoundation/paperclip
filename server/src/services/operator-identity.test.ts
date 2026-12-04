import { describe, expect, it, vi } from "vitest";
import type { Db } from "@paperclipai/db";
import { operatorIdentityService } from "./operator-identity.js";

const scope = { companyId: "company-a", connectionId: "connection-a", transportActorId: "actor-a" };
const requestId = "12345678-1234-4234-8234-123456789abc";
const result = { requestId, hostname: "TEST-PC", os: "windows", currentUser: "TEST\\operator", userSid: "S-1-5-21-1-2-3-1001", windowsSessionId: 2, logonId: "0x1234" };
const binding = { ...scope, requiredHostname: result.hostname, requiredUserSid: result.userSid, requiredWindowsSessionId: 2, requiredLogonId: "0x1234" };
function fixture(rows: unknown[] = []) {
  const returning = vi.fn().mockResolvedValue(rows);
  const where = vi.fn().mockReturnValue({ returning });
  const set = vi.fn().mockReturnValue({ where });
  const update = vi.fn().mockReturnValue({ set });
  const values = vi.fn().mockReturnValue({ returning });
  const insert = vi.fn().mockReturnValue({ values });
  return { service: operatorIdentityService({ update, insert } as unknown as Db), update, insert, values };
}
describe("identity queue service boundary", () => {
  it("rejects expired requests before writing", async () => {
    const f = fixture();
    await expect(f.service.request(scope, "requester", { operation: "identity.v1", requestId, expiresAt: new Date(0).toISOString() })).rejects.toThrow();
    expect(f.insert).not.toHaveBeenCalled();
  });
  it("rejects command payloads before writing", async () => {
    const f = fixture();
    await expect(f.service.request(scope, "requester", { operation: "identity.v1", requestId, expiresAt: new Date(Date.now() + 30_000).toISOString(), command: "whoami" })).rejects.toThrow();
    expect(f.insert).not.toHaveBeenCalled();
  });
  it("returns conflict when a conditional claim affects no row", async () => {
    await expect(fixture().service.claim(scope, requestId)).rejects.toMatchObject({ status: 409 });
  });
  it("rejects a transport mismatch before writing a result", async () => {
    const f = fixture();
    await expect(f.service.complete({ ...scope, transportActorId: "other" }, binding, result)).rejects.toThrow();
    expect(f.update).not.toHaveBeenCalled();
  });
  it("rejects duplicate or expired completion", async () => {
    await expect(fixture().service.complete(scope, binding, result)).rejects.toMatchObject({ status: 409 });
  });
});
