import { pgTable, uuid, text, timestamp, jsonb, index } from "drizzle-orm/pg-core";
import { companies } from "./companies.js";

// No commands, paths, credentials, or diagnostic output belong in this queue.
export const operatorIdentityRequests = pgTable("operator_identity_requests", {
  id: uuid("id").primaryKey(),
  companyId: uuid("company_id").notNull().references(() => companies.id),
  connectionId: text("connection_id").notNull(),
  transportActorId: text("transport_actor_id").notNull(),
  requestedByActorId: text("requested_by_actor_id").notNull(),
  state: text("state").notNull().default("pending"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  claimedAt: timestamp("claimed_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  result: jsonb("result").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ scope: index("operator_identity_requests_scope_idx").on(t.companyId, t.connectionId, t.transportActorId) }));
