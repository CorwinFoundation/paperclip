-- Identity-only queue. Historical schema changes already have migrations through 0131.
CREATE TABLE "operator_identity_requests" (
  "id" uuid PRIMARY KEY NOT NULL,
  "company_id" uuid NOT NULL REFERENCES "public"."companies"("id"),
  "connection_id" text NOT NULL,
  "transport_actor_id" text NOT NULL,
  "requested_by_actor_id" text NOT NULL,
  "state" text DEFAULT 'pending' NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "claimed_at" timestamp with time zone,
  "completed_at" timestamp with time zone,
  "result" jsonb,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "operator_identity_requests_scope_idx" ON "operator_identity_requests" USING btree ("company_id", "connection_id", "transport_actor_id");
