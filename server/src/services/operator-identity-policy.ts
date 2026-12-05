/** Identity-only transport policy. Persistence must atomically compare-and-set pending -> claimed. */
export interface OperatorSessionBinding {
  companyId: string;
  issueId: string;
  connectionId: string;
  machine: string;
  userSid: string;
  logonId: string;
  sessionId: number;
}
export interface OperatorIdentityRequest extends OperatorSessionBinding {
  id: string;
  operation: "identity.v1";
  expiresAt: number;
  state: "pending" | "claimed" | "completed";
}
export interface OperatorConnection extends OperatorSessionBinding {
  revokedAt: number | null;
}
const bindingKeys = ["companyId", "issueId", "connectionId", "machine", "userSid", "logonId", "sessionId"] as const;

function assertBinding(expected: OperatorSessionBinding, actual: OperatorSessionBinding) {
  for (const key of bindingKeys) {
    const value = expected[key];
    if ((typeof value === "string" && value.trim().length === 0)
      || (key === "sessionId" && (!Number.isSafeInteger(value) || Number(value) <= 0))
      || value !== actual[key]) throw new Error("operator_session_mismatch");
  }
}

export function authorizeOperatorIdentity(
  request: OperatorIdentityRequest,
  connection: OperatorConnection,
  observedSession: OperatorSessionBinding,
  now: number,
  phase: "claim" | "result",
) {
  if (request.operation !== "identity.v1") throw new Error("operator_operation_not_supported");
  if (!Number.isFinite(now) || !Number.isFinite(request.expiresAt) || now >= request.expiresAt) {
    throw new Error("operator_request_expired");
  }
  if (connection.revokedAt !== null) throw new Error("operator_connection_revoked");
  assertBinding(request, connection);
  assertBinding(connection, observedSession);
  if (request.state !== (phase === "claim" ? "pending" : "claimed")) {
    throw new Error("operator_request_state_conflict");
  }
}
