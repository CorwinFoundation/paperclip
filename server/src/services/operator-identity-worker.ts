import { operatorIdentityResultSchema, parseOperatorIdentityRequest } from "@paperclipai/shared";

// A provisioned Windows transport supplies these operations. No queue enumeration,
// commands, file paths, result reads, startup hooks, or retry callbacks are accepted.
export type IdentityTransport = {
  claim(requestId: string): Promise<unknown>;
  collectIdentity(): Promise<unknown>;
  complete(requestId: string, result: unknown): Promise<unknown>;
};

export async function runOperatorIdentityOnce(
  input: unknown,
  transport: IdentityTransport,
  now = Date.now,
): Promise<void> {
  const request = parseOperatorIdentityRequest(input, now());
  const claim = parseOperatorIdentityRequest(await transport.claim(request.requestId), now());
  if (claim.requestId !== request.requestId || claim.expiresAt !== request.expiresAt) {
    throw new Error("Identity claim mismatch");
  }
  const identity = operatorIdentityResultSchema.omit({ requestId: true })
    .parse(await transport.collectIdentity());
  // Collection can outlive the reservation. Never submit an expired result.
  parseOperatorIdentityRequest(request, now());
  await transport.complete(request.requestId, { requestId: request.requestId, ...identity });
}
