import { z } from "zod";

// Identity only. Unknown fields must fail rather than become a command channel.
export const OPERATOR_IDENTITY_MAX_TTL_MS = 60_000;
const boundedText = z.string().min(1).max(128).regex(/^[^\x00-\x1f\x7f]+$/u);
export const operatorIdentityRequestSchema = z.object({
  operation: z.literal("identity.v1"),
  requestId: z.string().uuid(),
  expiresAt: z.string().datetime(),
}).strict();
export const operatorIdentityClaimSchema = z.object({}).strict();
export const operatorIdentityResultSchema = z.object({
  requestId: z.string().uuid(),
  hostname: z.string().min(1).max(63).regex(/^[A-Za-z0-9][A-Za-z0-9-]*$/),
  os: z.literal("windows"),
  currentUser: boundedText,
  userSid: z.string().max(184).regex(/^S-1-(?:\d{1,10}-){1,14}\d{1,10}$/),
  windowsSessionId: z.number().int().min(1).max(0xffffffff),
  logonId: z.string().max(18).regex(/^0x[0-9a-fA-F]{1,16}$/),
}).strict();
export type OperatorIdentityRequest = z.infer<typeof operatorIdentityRequestSchema>;
export type OperatorIdentityResult = z.infer<typeof operatorIdentityResultSchema>;

export function parseOperatorIdentityRequest(input: unknown, nowMs: number): OperatorIdentityRequest {
  const request = operatorIdentityRequestSchema.parse(input);
  const ttl = Date.parse(request.expiresAt) - nowMs;
  if (!Number.isFinite(nowMs) || ttl <= 0 || ttl > OPERATOR_IDENTITY_MAX_TTL_MS) {
    throw new Error("Identity request expiry must be within the next 60 seconds");
  }
  return request;
}

// Bindings come only from subsequent authorized provisioning, never from a result.
export type OperatorSessionBinding = {
  companyId: string;
  connectionId: string;
  transportActorId: string;
  requiredHostname: string;
  requiredUserSid: string;
  requiredWindowsSessionId: number;
  requiredLogonId: string;
};

export function assertOperatorIdentityBinding(
  binding: OperatorSessionBinding,
  scope: { companyId: string; connectionId: string; transportActorId: string },
  result: OperatorIdentityResult,
): void {
  if (
    !binding.companyId || !binding.connectionId || !binding.transportActorId ||
    scope.companyId !== binding.companyId ||
    scope.connectionId !== binding.connectionId ||
    scope.transportActorId !== binding.transportActorId ||
    result.hostname.toLowerCase() !== binding.requiredHostname.toLowerCase() ||
    result.userSid !== binding.requiredUserSid ||
    result.windowsSessionId !== binding.requiredWindowsSessionId ||
    result.logonId.toLowerCase() !== binding.requiredLogonId.toLowerCase()
  ) {
    throw new Error("Identity result does not match the provisioned operator session");
  }
}
