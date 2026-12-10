import { describe, expect, it } from "vitest";
import {
  assertOperatorIdentityBinding,
  operatorIdentityClaimSchema,
  operatorIdentityRequestSchema,
  operatorIdentityResultSchema,
  parseOperatorIdentityRequest,
} from "./operator-identity.js";

const now = Date.parse("2026-12-04T16:00:00Z");
const request = {
  operation: "identity.v1", requestId: "12345678-1234-4234-8234-123456789abc",
  expiresAt: new Date(now + 60_000).toISOString(),
};
// Synthetic offline data, not a discovered machine or provisioning binding.
const result = {
  requestId: request.requestId, hostname: "TEST-PC", os: "windows", currentUser: "TEST\\operator",
  userSid: "S-1-5-21-1-2-3-1001", windowsSessionId: 2, logonId: "0x1234",
};
const binding = {
  companyId: "company-a", connectionId: "test", transportActorId: "actor-a",
  requiredHostname: result.hostname, requiredUserSid: result.userSid,
  requiredWindowsSessionId: result.windowsSessionId, requiredLogonId: result.logonId,
};
const scope = { companyId: "company-a", connectionId: "test", transportActorId: "actor-a" };

describe("identity-only operator protocol", () => {
  it("accepts a bounded identity request and result", () => {
    expect(parseOperatorIdentityRequest(request, now)).toEqual(request);
    expect(operatorIdentityResultSchema.parse(result)).toEqual(result);
    expect(() => assertOperatorIdentityBinding(binding, scope, operatorIdentityResultSchema.parse(result))).not.toThrow();
  });
  it.each([0, -1, 60_001])("rejects expired or excessive TTL %s", (ttl) => {
    expect(() => parseOperatorIdentityRequest({ ...request, expiresAt: new Date(now + ttl).toISOString() }, now)).toThrow();
  });
  it("rejects invalid clocks and timestamp forms", () => {
    expect(() => parseOperatorIdentityRequest(request, NaN)).toThrow();
    expect(operatorIdentityRequestSchema.safeParse({ ...request, expiresAt: "tomorrow" }).success).toBe(false);
  });
  it.each(["command", "script", "path", "host", "args", "url", "ssh", "resultPath"])("rejects arbitrary %s fields everywhere", (key) => {
    expect(operatorIdentityRequestSchema.safeParse({ ...request, [key]: "payload" }).success).toBe(false);
    expect(operatorIdentityClaimSchema.safeParse({ [key]: "payload" }).success).toBe(false);
    expect(operatorIdentityResultSchema.safeParse({ ...result, [key]: "payload" }).success).toBe(false);
  });
  it.each(["ssh", "exec", "identity.v2"])("rejects operation %s", (operation) => {
    expect(operatorIdentityRequestSchema.safeParse({ ...request, operation }).success).toBe(false);
  });
  it.each([
    { hostname: "../host" }, { hostname: "x".repeat(64) }, { currentUser: "x\nsecret" },
    { currentUser: "x".repeat(129) }, { userSid: "unknown" }, { windowsSessionId: 0 },
    { windowsSessionId: -1 }, { windowsSessionId: 1.5 }, { logonId: "shell" }, { os: "linux" },
  ])("rejects malformed or unavailable identity %j", (change) => {
    expect(operatorIdentityResultSchema.safeParse({ ...result, ...change }).success).toBe(false);
  });
  it.each([
    { companyId: "company-b" }, { connectionId: "other" }, { transportActorId: "actor-b" },
  ])("rejects mismatched transport scope %j", (change) => {
    expect(() => assertOperatorIdentityBinding(binding, { ...scope, ...change }, operatorIdentityResultSchema.parse(result))).toThrow();
  });
  it.each([
    { hostname: "OTHER-PC" }, { userSid: "S-1-5-21-1-2-3-1002" },
    { windowsSessionId: 3 }, { logonId: "0x5678" },
  ])("rejects mismatched operator session %j", (change) => {
    expect(() => assertOperatorIdentityBinding(binding, scope, operatorIdentityResultSchema.parse({ ...result, ...change }))).toThrow();
  });
});
