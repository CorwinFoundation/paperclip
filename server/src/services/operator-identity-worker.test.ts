import { describe, expect, it, vi } from "vitest";
import { runOperatorIdentityOnce } from "./operator-identity-worker.js";

const request = { operation: "identity.v1", requestId: "12345678-1234-4234-8234-123456789abc", expiresAt: new Date(50_000).toISOString() };
const identity = { hostname: "TEST-PC", os: "windows", currentUser: "TEST\\operator", userSid: "S-1-5-21-1-2-3-1001", windowsSessionId: 2, logonId: "0x1234" };
function fixture() {
  return { claim: vi.fn().mockResolvedValue(request), collectIdentity: vi.fn().mockResolvedValue(identity), complete: vi.fn().mockResolvedValue({ requestId: request.requestId }) };
}
describe("identity-only single-attempt worker", () => {
  it("claims and completes only the pinned request", async () => {
    const t = fixture();
    await runOperatorIdentityOnce(request, t, () => 1_000);
    expect(t.claim.mock.calls).toEqual([[request.requestId]]);
    expect(t.complete.mock.calls).toEqual([[request.requestId, { requestId: request.requestId, ...identity }]]);
  });
  it("rejects command fields before transport access", async () => {
    const t = fixture();
    await expect(runOperatorIdentityOnce({ ...request, command: "scan" }, t, () => 1_000)).rejects.toThrow();
    expect(t.claim).not.toHaveBeenCalled();
  });
  it("does not collect after a denied or replayed claim", async () => {
    const t = fixture(); t.claim.mockRejectedValue(new Error("unavailable"));
    await expect(runOperatorIdentityOnce(request, t, () => 1_000)).rejects.toThrow();
    expect(t.collectIdentity).not.toHaveBeenCalled();
    expect(t.claim).toHaveBeenCalledTimes(1);
  });
  it("rejects a competing claim before collection", async () => {
    const t = fixture(); t.claim.mockResolvedValue({ ...request, requestId: "22345678-1234-4234-8234-123456789abc" });
    await expect(runOperatorIdentityOnce(request, t, () => 1_000)).rejects.toThrow();
    expect(t.collectIdentity).not.toHaveBeenCalled();
  });
  it.each(["collection", "completion"])("does not retry after %s failure", async (stage) => {
    const t = fixture();
    if (stage === "collection") t.collectIdentity.mockRejectedValue(new Error("failed"));
    else t.complete.mockRejectedValue(new Error("failed"));
    await expect(runOperatorIdentityOnce(request, t, () => 1_000)).rejects.toThrow();
    expect(t.claim).toHaveBeenCalledTimes(1);
    expect(t.collectIdentity).toHaveBeenCalledTimes(1);
    expect(t.complete).toHaveBeenCalledTimes(stage === "collection" ? 0 : 1);
  });
  it("does not complete after expiry during collection", async () => {
    const t = fixture(); const now = vi.fn().mockReturnValueOnce(1_000).mockReturnValueOnce(1_000).mockReturnValue(50_000);
    await expect(runOperatorIdentityOnce(request, t, now)).rejects.toThrow();
    expect(t.complete).not.toHaveBeenCalled();
  });
  it("rejects extra identity payload rather than forwarding it", async () => {
    const t = fixture(); t.collectIdentity.mockResolvedValue({ ...identity, stdout: "private" });
    await expect(runOperatorIdentityOnce(request, t, () => 1_000)).rejects.toThrow();
    expect(t.complete).not.toHaveBeenCalled();
  });
  it.each([
    { windowsSessionId: 0 },
    { logonId: "S-1-5-5-0-1234" },
    { userSid: "operator" },
    { hostname: "host\\path" },
  ])("rejects unusable native identity %j before submission", async (invalid) => {
    const t = fixture();
    t.collectIdentity.mockResolvedValue({ ...identity, ...invalid });
    await expect(runOperatorIdentityOnce(request, t, () => 1_000)).rejects.toThrow();
    expect(t.complete).not.toHaveBeenCalled();
    expect(t.collectIdentity).toHaveBeenCalledTimes(1);
  });

});
