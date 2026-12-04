import { Router } from "express";
import { z } from "zod";
import type { Db } from "@paperclipai/db";
import { operatorIdentityClaimSchema, operatorIdentityRequestSchema, operatorIdentityResultSchema, type OperatorSessionBinding } from "@paperclipai/shared";
import { forbidden, notFound } from "../errors.js";
import { assertCompanyAccess, getActorInfo } from "./authz.js";
import { operatorIdentityService } from "../services/operator-identity.js";
import { logActivity } from "../services/activity-log.js";

// Supplied by trusted provisioning, never by request bodies or identity results.
export type OperatorIdentityConnection = {
  binding: OperatorSessionBinding;
  requesterAgentIds: readonly string[];
};
export type OperatorIdentityConnectionResolver = (
  companyId: string, connectionId: string,
) => Promise<OperatorIdentityConnection | null>;

export function operatorIdentityRoutes(
  db: Db,
  resolveConnection: OperatorIdentityConnectionResolver = async () => null,
  service = operatorIdentityService(db),
  recordActivity = logActivity,
) {
  const router = Router();
  const base = "/companies/:companyId/operator-connections/:connectionId/identity-requests";
  for (const operation of ["request", "claim", "complete"] as const) {
    const path = operation === "request" ? base : `${base}/:requestId/${operation}`;
    router.post(path, async (req, res) => {
      const companyId = z.string().uuid().parse(req.params.companyId);
      const connectionId = z.string().uuid().parse(req.params.connectionId);
      assertCompanyAccess(req, companyId);
      // Local implicit board context is deliberately insufficient for transport identity.
      if (req.actor.type !== "agent" || !req.actor.agentId) throw forbidden("Authenticated agent required");
      const connection = await resolveConnection(companyId, connectionId);
      if (!connection) throw notFound("Operator connection not provisioned");
      const { binding, requesterAgentIds } = connection;
      if (binding.companyId !== companyId || binding.connectionId !== connectionId) {
        throw forbidden("Operator connection scope mismatch");
      }
      if (operation === "request") {
        if (!requesterAgentIds.includes(req.actor.agentId)) throw forbidden("Identity requester not authorized");
      } else if (req.actor.agentId !== binding.transportActorId) {
        throw forbidden("Operator transport identity required");
      }
      const scope = { companyId, connectionId, transportActorId: binding.transportActorId };
      let response;
      if (operation === "request") {
        response = await service.request(scope, req.actor.agentId, operatorIdentityRequestSchema.parse(req.body));
      } else {
        const requestId = z.string().uuid().parse(req.params.requestId);
        if (operation === "claim") {
          operatorIdentityClaimSchema.parse(req.body);
          response = await service.claim(scope, requestId);
        } else {
          const result = operatorIdentityResultSchema.parse(req.body);
          if (result.requestId !== requestId) throw forbidden("Identity request mismatch");
          response = await service.complete(scope, binding, result);
        }
      }
      await recordActivity(db, {
        ...getActorInfo(req), companyId, action: `operator_identity.${operation}`,
        entityType: "operator_identity_request", entityId: response.requestId,
        // Identity result fields are intentionally excluded from activity details.
        details: { connectionId },
      });
      res.status(operation === "request" ? 201 : 200).json(response);
    });
  }
  return router;
}
