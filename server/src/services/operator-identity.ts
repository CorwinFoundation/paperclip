import { and, eq, gt, sql } from "drizzle-orm";
import { operatorIdentityRequests, type Db } from "@paperclipai/db";
import { assertOperatorIdentityBinding, operatorIdentityResultSchema, parseOperatorIdentityRequest, type OperatorSessionBinding } from "@paperclipai/shared";
import { conflict } from "../errors.js";

type Scope = Pick<OperatorSessionBinding, "companyId" | "connectionId" | "transportActorId">;
export function operatorIdentityService(db: Db) {
  const scopeWhere = (scope: Scope) => and(
    eq(operatorIdentityRequests.companyId, scope.companyId),
    eq(operatorIdentityRequests.connectionId, scope.connectionId),
    eq(operatorIdentityRequests.transportActorId, scope.transportActorId),
  );
  return {
    async request(scope: Scope, requestedByActorId: string, input: unknown) {
      const request = parseOperatorIdentityRequest(input, Date.now());
      const [row] = await db.insert(operatorIdentityRequests).values({
        id: request.requestId, ...scope, requestedByActorId, expiresAt: new Date(request.expiresAt),
      }).returning({ requestId: operatorIdentityRequests.id });
      return row;
    },
    // Exact request only: never drain competing work. No reclaim after expiry or crash.
    async claim(scope: Scope, requestId: string) {
      const [row] = await db.update(operatorIdentityRequests).set({ state: "claimed", claimedAt: sql`now()` }).where(and(
        scopeWhere(scope), eq(operatorIdentityRequests.id, requestId),
        eq(operatorIdentityRequests.state, "pending"), gt(operatorIdentityRequests.expiresAt, sql`now()`),
      )).returning({ requestId: operatorIdentityRequests.id, expiresAt: operatorIdentityRequests.expiresAt });
      if (!row) throw conflict("Identity request unavailable or expired");
      return { operation: "identity.v1" as const, requestId: row.requestId, expiresAt: row.expiresAt.toISOString() };
    },
    async complete(scope: Scope, binding: OperatorSessionBinding, input: unknown) {
      const result = operatorIdentityResultSchema.parse(input);
      assertOperatorIdentityBinding(binding, scope, result);
      const [row] = await db.update(operatorIdentityRequests).set({ state: "completed", completedAt: sql`now()`, result }).where(and(
        scopeWhere(scope), eq(operatorIdentityRequests.id, result.requestId),
        eq(operatorIdentityRequests.state, "claimed"), gt(operatorIdentityRequests.expiresAt, sql`now()`),
      )).returning({ requestId: operatorIdentityRequests.id });
      if (!row) throw conflict("Identity request unavailable or expired");
      return row;
    },
  };
}
