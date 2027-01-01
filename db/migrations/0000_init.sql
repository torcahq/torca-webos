-- pg_trgm serves the ticket search (ILIKE %…%); every stock Postgres ships it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"password" text,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bridges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	"connected" boolean DEFAULT false NOT NULL,
	CONSTRAINT "bridges_org_name" UNIQUE("org_id","name"),
	CONSTRAINT "bridges_org_id" UNIQUE("org_id","id")
);
--> statement-breakpoint
CREATE TABLE "connection_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"hmac" text NOT NULL,
	"prefix" text NOT NULL,
	"scopes" text[] DEFAULT '{share}'::text[] NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"first_used_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"installation_id" text
);
--> statement-breakpoint
CREATE TABLE "events" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"source" text NOT NULL,
	"id" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"ticket_id" integer,
	"job_key" text,
	"created_by" text,
	"body" text,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "events_source_id_pk" PRIMARY KEY("bridge_id","source","id")
);
--> statement-breakpoint
CREATE TABLE "hosts" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"name" text NOT NULL,
	"accepting" boolean NOT NULL,
	"draining" boolean NOT NULL,
	"slots_used" integer NOT NULL,
	"slots_limit" integer NOT NULL,
	"scratch_free_gb" double precision,
	"report_age_s" integer,
	"stale" boolean NOT NULL,
	"runners" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"guards" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "hosts_pkey" PRIMARY KEY("bridge_id","name")
);
--> statement-breakpoint
CREATE TABLE "ingest_rate" (
	"token_id" uuid PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"calls" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ingest_state" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"epoch" text NOT NULL,
	"instance_id" text,
	"share" text[],
	"torca_version" text,
	"requests" text[],
	"host_actions" boolean,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ingest_state_pkey" PRIMARY KEY("bridge_id")
);
--> statement-breakpoint
CREATE TABLE "log_chunks" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"offset" integer NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"n_lines" integer,
	"end" boolean DEFAULT false NOT NULL,
	"tail" boolean DEFAULT false NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	CONSTRAINT "log_chunks_pkey" PRIMARY KEY("bridge_id","job_key","offset")
);
--> statement-breakpoint
CREATE TABLE "log_lines" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"n" integer NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"level" text NOT NULL,
	"message" text NOT NULL,
	CONSTRAINT "log_lines_job_key_n_pk" PRIMARY KEY("bridge_id","job_key","n")
);
--> statement-breakpoint
CREATE TABLE "log_watches" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "log_watches_pkey" PRIMARY KEY("bridge_id","job_key")
);
--> statement-breakpoint
CREATE TABLE "plan_tickets" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"ticket_id" integer NOT NULL,
	"project" text NOT NULL,
	"position" integer,
	"likely_host" text,
	"wave" integer,
	"eta_s" integer,
	"starts_at" timestamp with time zone,
	"code" text,
	"reason" text,
	CONSTRAINT "plan_tickets_pkey" PRIMARY KEY("bridge_id","ticket_id")
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"horizon_s" double precision NOT NULL,
	"lookahead" integer NOT NULL,
	"placed" integer NOT NULL,
	"cut" boolean NOT NULL,
	"old" boolean NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "plans_pkey" PRIMARY KEY("bridge_id")
);
--> statement-breakpoint
CREATE TABLE "records" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"rev" text NOT NULL,
	"as_of" timestamp with time zone NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "records_pkey" PRIMARY KEY("bridge_id","kind","key")
);
--> statement-breakpoint
CREATE TABLE "requests" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"args" jsonb NOT NULL,
	"expect" jsonb NOT NULL,
	"asked_by" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"not_before" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"signed" text NOT NULL,
	"state" text DEFAULT 'waiting' NOT NULL,
	"result" jsonb,
	"sent_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"undoes" text,
	CONSTRAINT "requests_pkey" PRIMARY KEY("id")
);
--> statement-breakpoint
CREATE TABLE "routes" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"route" text NOT NULL,
	"unstarted" integer NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "routes_pkey" PRIMARY KEY("bridge_id","route")
);
--> statement-breakpoint
CREATE TABLE "run_logs" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"host_log_path" text,
	"fetched_at" timestamp with time zone NOT NULL,
	"final" boolean DEFAULT false NOT NULL,
	CONSTRAINT "run_logs_pkey" PRIMARY KEY("bridge_id","job_key")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"job_key" text NOT NULL,
	"run_id" text NOT NULL,
	"ticket_id" integer,
	"project" text,
	"runner" text,
	"route" text,
	"host" text,
	"state" text NOT NULL,
	"phase" text,
	"started" timestamp with time zone,
	"duration_s" integer,
	"run_url" text,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "runs_pkey" PRIMARY KEY("bridge_id","job_key")
);
--> statement-breakpoint
CREATE TABLE "samples" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"ts" timestamp with time zone NOT NULL,
	"slots_used" integer NOT NULL,
	"slots_total" integer NOT NULL,
	"hosts_reporting" integer NOT NULL,
	"ready" integer NOT NULL,
	"active_runs" integer NOT NULL,
	"in_review" integer NOT NULL,
	CONSTRAINT "samples_pkey" PRIMARY KEY("bridge_id","ts")
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"impersonated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"bridge" text NOT NULL,
	"synced_at" timestamp with time zone NOT NULL,
	"took_ms" integer NOT NULL,
	"last_error" text,
	"error_at" timestamp with time zone,
	"pauses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"budgets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"budgets_at" timestamp with time zone,
	CONSTRAINT "sync_state_pkey" PRIMARY KEY("bridge_id")
);
--> statement-breakpoint
CREATE TABLE "tickets" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"id" integer NOT NULL,
	"state" text NOT NULL,
	"title" text NOT NULL,
	"project" text NOT NULL,
	"priority" integer,
	"tier" text,
	"size" text,
	"runs" integer DEFAULT 0 NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"external_ref" text,
	"after_ids" integer[] DEFAULT '{}' NOT NULL,
	"branch" text,
	"pr_url" text,
	"cost_usd" double precision,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source_system" text,
	"source_type" text,
	"source_id" text,
	"source_key" text,
	"source_parent" text,
	"source_url" text,
	"source_rev" text,
	"grp" text,
	"release" text,
	"queue" text,
	"band" text,
	"priority_set_by" text,
	"priority_set_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tickets_pkey" PRIMARY KEY("bridge_id","id")
);
--> statement-breakpoint
CREATE TABLE "tqueues" (
	"org_id" text NOT NULL,
	"bridge_id" uuid NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"priority" text NOT NULL,
	"weight" integer NOT NULL,
	"share_pct" double precision NOT NULL,
	"max_running" integer,
	"route" text,
	"is_default" boolean NOT NULL,
	"paused" boolean NOT NULL,
	"projects" text[] DEFAULT '{}' NOT NULL,
	"running" integer NOT NULL,
	"ready" integer NOT NULL,
	"held" integer NOT NULL,
	"changed_at" timestamp with time zone,
	"changed_by" text,
	"deleted_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"old_names" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"tags" text[] DEFAULT '{}' NOT NULL,
	"in_review" integer,
	"blocked" integer,
	"stuck" integer,
	"needs_attention" boolean DEFAULT false NOT NULL,
	"seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tqueues_pkey" PRIMARY KEY("bridge_id","id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"username" text,
	"display_username" text,
	"role" text DEFAULT 'member' NOT NULL,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "users_username_unique" UNIQUE("username")
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bridges" ADD CONSTRAINT "bridges_org_id_workspaces_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_tokens" ADD CONSTRAINT "connection_tokens_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_rate" ADD CONSTRAINT "ingest_rate_token_id_connection_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."connection_tokens"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_state" ADD CONSTRAINT "ingest_state_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_chunks" ADD CONSTRAINT "log_chunks_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_lines" ADD CONSTRAINT "log_lines_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "log_watches" ADD CONSTRAINT "log_watches_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_tickets" ADD CONSTRAINT "plan_tickets_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "records" ADD CONSTRAINT "records_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "routes" ADD CONSTRAINT "routes_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_logs" ADD CONSTRAINT "run_logs_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "samples" ADD CONSTRAINT "samples_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_state" ADD CONSTRAINT "sync_state_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tqueues" ADD CONSTRAINT "tqueues_bridge_fk" FOREIGN KEY ("org_id","bridge_id") REFERENCES "public"."bridges"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_user" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "connection_tokens_hmac" ON "connection_tokens" USING btree ("hmac");--> statement-breakpoint
CREATE INDEX "connection_tokens_bridge" ON "connection_tokens" USING btree ("bridge_id");--> statement-breakpoint
CREATE INDEX "events_org" ON "events" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "events_ts" ON "events" USING btree ("ts");--> statement-breakpoint
CREATE INDEX "events_ticket" ON "events" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "events_kind" ON "events" USING btree ("kind");--> statement-breakpoint
CREATE INDEX "events_org_ts_key" ON "events" USING btree ("org_id","ts","bridge_id","source","id");--> statement-breakpoint
CREATE INDEX "events_org_ticket_ts_key" ON "events" USING btree ("org_id","ticket_id","ts","bridge_id","source","id");--> statement-breakpoint
CREATE INDEX "plan_tickets_org_position" ON "plan_tickets" USING btree ("org_id","position","bridge_id","ticket_id");--> statement-breakpoint
CREATE INDEX "requests_bridge_open" ON "requests" USING btree ("bridge_id","state","created_at");--> statement-breakpoint
CREATE INDEX "requests_org_created" ON "requests" USING btree ("org_id","created_at","id");--> statement-breakpoint
CREATE INDEX "runs_org" ON "runs" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "runs_ticket" ON "runs" USING btree ("ticket_id");--> statement-breakpoint
CREATE INDEX "runs_started" ON "runs" USING btree ("started");--> statement-breakpoint
CREATE INDEX "runs_org_sort_key" ON "runs" USING btree ("org_id",coalesce("started", "seen_at"),"bridge_id","job_key");--> statement-breakpoint
CREATE INDEX "runs_org_project_sort_key" ON "runs" USING btree ("org_id","project",coalesce("started", "seen_at"),"bridge_id","job_key");--> statement-breakpoint
CREATE INDEX "runs_org_ticket_sort_key" ON "runs" USING btree ("org_id","ticket_id",coalesce("started", "seen_at"),"bridge_id","job_key");--> statement-breakpoint
CREATE INDEX "sessions_user" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "tickets_bridge_grp" ON "tickets" USING btree ("bridge_id","grp");--> statement-breakpoint
CREATE INDEX "tickets_bridge_release" ON "tickets" USING btree ("bridge_id","release");--> statement-breakpoint
CREATE INDEX "tickets_org" ON "tickets" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "tickets_state" ON "tickets" USING btree ("state");--> statement-breakpoint
CREATE INDEX "tickets_updated" ON "tickets" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "tickets_org_updated_key" ON "tickets" USING btree ("org_id","updated_at","bridge_id","id");--> statement-breakpoint
CREATE INDEX "tickets_org_state_updated_key" ON "tickets" USING btree ("org_id","state","updated_at","bridge_id","id");--> statement-breakpoint
CREATE INDEX "tickets_org_project_updated_key" ON "tickets" USING btree ("org_id","project","updated_at","bridge_id","id");--> statement-breakpoint
CREATE INDEX "tickets_org_grp" ON "tickets" USING btree ("org_id","grp");--> statement-breakpoint
CREATE INDEX "tickets_org_release" ON "tickets" USING btree ("org_id","release");--> statement-breakpoint
CREATE INDEX "tickets_org_queue_state" ON "tickets" USING btree ("org_id","queue","state","updated_at");--> statement-breakpoint
CREATE INDEX "tickets_title_trgm" ON "tickets" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tickets_source_key_trgm" ON "tickets" USING gin ("source_key" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tickets_external_ref_trgm" ON "tickets" USING gin ("external_ref" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tqueues_org_name" ON "tqueues" USING btree ("org_id","name");--> statement-breakpoint
CREATE INDEX "verifications_identifier" ON "verifications" USING btree ("identifier");--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_state" CHECK ("state" IN ('waiting','sent','done','refused','failed','unknown','expired','undone'));--> statement-breakpoint
INSERT INTO "workspaces" ("id", "name") VALUES ('default', 'Default');
