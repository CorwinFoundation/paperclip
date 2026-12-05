import { describe, expect, it } from "vitest";
import { authorizeOperatorIdentity, type OperatorIdentityRequest, type OperatorConnection } from "./operator-identity-policy.js";

const session = { companyId: "company-a", issueId: "issue-a", connectionId: "connection-a", machine: "WIN-A", userSid: "S-1-5-21-1", logonId: "0x123", sessionId: 1 };
const connection: OperatorConnection = { ...session, revokedAt: null };
const request: OperatorIdentityRequest = { ...session, id: "request-a", operation: "identity.v1", expiresAt: 200, state: "pending" };

describe("identity-only operator transport policy", () => {
  it("permits the bound live session to claim and return identity", () => {
    expect(() => authorizeOperatorIdentity(request, connection, session, 100, "claim")).not.toThrow();
    expect(() => authorizeOperatorIdentity({ ...request, state: "claimed" }, connection, session, 100, "result")).not.toThrow();
  });
  it.each(["companyId", "issueId", "connectionId", "machine", "userSid", "logonId", "sessionId"] as const)("rejects changed %s on connection or observed session", (key) => {
    const changed = { [key]: key === "sessionId" ? 2 : "other" };
    expect(() => authorizeOperatorIdentity(request, { ...connection, ...changed }, session, 100, "claim")).toThrow("operator_session_mismatch");
    expect(() => authorizeOperatorIdentity(request, connection, { ...session, ...changed }, 100, "claim")).toThrow("operator_session_mismatch");
  });
  it.each([200, 201, NaN, Infinity])("rejects expired or invalid clock %s", (now) => {
    expect(() => authorizeOperatorIdentity(request, connection, session, now, "claim")).toThrow("operator_request_expired");
  });
  it("rejects invalid expiry and revoked connections at both phases", () => {
    expect(() => authorizeOperatorIdentity({ ...request, expiresAt: NaN }, connection, session, 100, "claim")).toThrow("operator_request_expired");
    for (const phase of ["claim", "result"] as const) {
      expect(() => authorizeOperatorIdentity(request, { ...connection, revokedAt: 0 }, session, 100, phase)).toThrow("operator_connection_revoked");
    }
  });
  it("rejects duplicate claims, premature results and completed result replay", () => {
    expect(() => authorizeOperatorIdentity({ ...request, state: "claimed" }, connection, session, 100, "claim")).toThrow("operator_request_state_conflict");
    expect(() => authorizeOperatorIdentity(request, connection, session, 100, "result")).toThrow("operator_request_state_conflict");
    expect(() => authorizeOperatorIdentity({ ...request, state: "completed" }, connection, session, 100, "result")).toThrow("operator_request_state_conflict");
  });
  it("rejects non-identity operations even when typed input is bypassed", () => {
    expect(() => authorizeOperatorIdentity({ ...request, operation: "exec" } as unknown as OperatorIdentityRequest, connection, session, 100, "claim")).toThrow("operator_operation_not_supported");
  });
  it.each([0, -1, 1.5, NaN])("rejects noninteractive/invalid session %s", (sessionId) => {
    expect(() => authorizeOperatorIdentity({ ...request, sessionId }, { ...connection, sessionId }, { ...session, sessionId }, 100, "claim")).toThrow("operator_session_mismatch");
  });
});
