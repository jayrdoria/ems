-- CreateEnum
CREATE TYPE "Role" AS ENUM ('ADMIN', 'OPERATOR');

-- CreateEnum
CREATE TYPE "DomainStatus" AS ENUM ('PENDING_DNS', 'ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "PairStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'DISABLED');

-- CreateEnum
CREATE TYPE "HealthDecision" AS ENUM ('ADVANCE', 'HOLD', 'STEP_BACK', 'PAUSE');

-- CreateEnum
CREATE TYPE "ContactStatus" AS ENUM ('ACTIVE', 'INVALID');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SuppressionReason" AS ENUM ('UNSUBSCRIBE', 'HARD_BOUNCE', 'SOFT_BOUNCE_LIMIT', 'COMPLAINT', 'MANUAL', 'IMPORT');

-- CreateEnum
CREATE TYPE "TemplateSource" AS ENUM ('MAILCRAFT', 'MANUAL');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'SCHEDULED', 'SENDING', 'PAUSED', 'COMPLETED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('QUEUED', 'INJECTED', 'DELIVERED', 'DEFERRED', 'BOUNCED_SOFT', 'BOUNCED_HARD', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "EventType" AS ENUM ('INJECTED', 'DELIVERED', 'DEFERRED', 'BOUNCE_HARD', 'BOUNCE_SOFT', 'COMPLAINT', 'OPEN', 'CLICK', 'UNSUBSCRIBE');

-- CreateEnum
CREATE TYPE "StatScope" AS ENUM ('GLOBAL', 'BRAND', 'CAMPAIGN', 'PAIR');

-- CreateTable
CREATE TABLE "user" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" "Role" NOT NULL DEFAULT 'OPERATOR',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "password_hash" TEXT,
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_setting" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "app_setting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "brand" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "from_name" TEXT NOT NULL,
    "from_local_part" TEXT NOT NULL DEFAULT 'news',
    "reply_to" TEXT,
    "postal_address" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "brand_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sending_domain" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "dkim_selector" TEXT NOT NULL DEFAULT 'ems1',
    "status" "DomainStatus" NOT NULL DEFAULT 'PENDING_DNS',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sending_domain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sending_ip" (
    "id" UUID NOT NULL,
    "address" INET NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sending_ip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sending_pair" (
    "id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "domain_id" UUID NOT NULL,
    "ip_id" UUID NOT NULL,
    "hostname" TEXT NOT NULL,
    "brand_id" UUID,
    "status" "PairStatus" NOT NULL DEFAULT 'DRAFT',
    "paused_reason" TEXT,
    "paused_at" TIMESTAMPTZ(3),
    "warmup_plan_id" UUID,
    "warmup_started_on" DATE,
    "cap_override" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sending_pair_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warmup_plan" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warmup_plan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warmup_stage" (
    "id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "day_from" INTEGER NOT NULL,
    "day_to" INTEGER,
    "daily_cap" INTEGER NOT NULL,

    CONSTRAINT "warmup_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "domain_health_snapshot" (
    "pair_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "warmup_day" INTEGER,
    "daily_cap" INTEGER NOT NULL,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "bounce_hard" INTEGER NOT NULL DEFAULT 0,
    "bounce_soft" INTEGER NOT NULL DEFAULT 0,
    "deferred" INTEGER NOT NULL DEFAULT 0,
    "complaints" INTEGER NOT NULL DEFAULT 0,
    "bounce_rate" DECIMAL(7,6) NOT NULL DEFAULT 0,
    "complaint_rate" DECIMAL(7,6) NOT NULL DEFAULT 0,
    "deferral_rate" DECIMAL(7,6) NOT NULL DEFAULT 0,
    "blocklisted" BOOLEAN,
    "reputation" TEXT,
    "decision" "HealthDecision",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "domain_health_snapshot_pkey" PRIMARY KEY ("pair_id","day")
);

-- CreateTable
CREATE TABLE "contact" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "country" CHAR(2),
    "brand_slugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "ContactStatus" NOT NULL DEFAULT 'ACTIVE',
    "source" TEXT,
    "consent_source" TEXT,
    "consent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_list" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "brand_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "contact_list_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "list_membership" (
    "list_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "import_job_id" UUID,
    "added_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "list_membership_pkey" PRIMARY KEY ("list_id","contact_id")
);

-- CreateTable
CREATE TABLE "import_job" (
    "id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "created_by_id" UUID,
    "file_name" TEXT NOT NULL,
    "file_size" BIGINT NOT NULL,
    "storage_path" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "status" "ImportStatus" NOT NULL DEFAULT 'PENDING',
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "imported" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "invalid" INTEGER NOT NULL DEFAULT 0,
    "suppressed" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_row_error" (
    "id" BIGSERIAL NOT NULL,
    "import_job_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "email" TEXT,
    "reason" TEXT NOT NULL,

    CONSTRAINT "import_row_error_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppression" (
    "email" TEXT NOT NULL,
    "reason" "SuppressionReason" NOT NULL,
    "source" TEXT,
    "campaign_id" UUID,
    "message_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppression_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "template" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "brand_id" UUID NOT NULL,
    "html" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "source" "TemplateSource" NOT NULL DEFAULT 'MAILCRAFT',
    "size_bytes" INTEGER NOT NULL,
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "template_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "brand_id" UUID NOT NULL,
    "template_id" UUID NOT NULL,
    "list_id" UUID NOT NULL,
    "subject" TEXT NOT NULL,
    "preheader" TEXT,
    "status" "CampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "scheduled_at" TIMESTAMPTZ(3),
    "send_window_start" INTEGER,
    "send_window_end" INTEGER,
    "throttle_per_hour" INTEGER,
    "track_opens" BOOLEAN NOT NULL DEFAULT true,
    "track_clicks" BOOLEAN NOT NULL DEFAULT true,
    "total_recipients" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_link" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "url" TEXT NOT NULL,

    CONSTRAINT "campaign_link_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "pair_id" UUID,
    "email" TEXT NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'QUEUED',
    "skip_reason" TEXT,
    "mta_queue_id" TEXT,
    "injected_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "last_event_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "event" (
    "id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "type" "EventType" NOT NULL,
    "message_id" UUID,
    "campaign_id" UUID,
    "contact_id" UUID,
    "pair_id" UUID,
    "link_id" UUID,
    "is_machine" BOOLEAN NOT NULL DEFAULT false,
    "dedupe_key" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_pkey" PRIMARY KEY ("id","occurred_at")
) PARTITION BY RANGE ("occurred_at");

-- CreateTable
CREATE TABLE "daily_stat" (
    "scope" "StatScope" NOT NULL,
    "scope_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "injected" INTEGER NOT NULL DEFAULT 0,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "deferred" INTEGER NOT NULL DEFAULT 0,
    "bounce_hard" INTEGER NOT NULL DEFAULT 0,
    "bounce_soft" INTEGER NOT NULL DEFAULT 0,
    "complaints" INTEGER NOT NULL DEFAULT 0,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "unique_opens" INTEGER NOT NULL DEFAULT 0,
    "machine_opens" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "unique_clicks" INTEGER NOT NULL DEFAULT 0,
    "bot_clicks" INTEGER NOT NULL DEFAULT 0,
    "unsubscribes" INTEGER NOT NULL DEFAULT 0,
    "computed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "daily_stat_pkey" PRIMARY KEY ("scope","scope_id","day")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE INDEX "audit_log_created_at_idx" ON "audit_log"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_entity_type_entity_id_idx" ON "audit_log"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_log_actor_id_created_at_idx" ON "audit_log"("actor_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "brand_slug_key" ON "brand"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "sending_domain_name_key" ON "sending_domain"("name");

-- CreateIndex
CREATE UNIQUE INDEX "sending_ip_address_key" ON "sending_ip"("address");

-- CreateIndex
CREATE UNIQUE INDEX "sending_pair_number_key" ON "sending_pair"("number");

-- CreateIndex
CREATE UNIQUE INDEX "sending_pair_domain_id_key" ON "sending_pair"("domain_id");

-- CreateIndex
CREATE UNIQUE INDEX "sending_pair_ip_id_key" ON "sending_pair"("ip_id");

-- CreateIndex
CREATE UNIQUE INDEX "sending_pair_hostname_key" ON "sending_pair"("hostname");

-- CreateIndex
CREATE INDEX "sending_pair_status_idx" ON "sending_pair"("status");

-- CreateIndex
CREATE UNIQUE INDEX "warmup_plan_name_key" ON "warmup_plan"("name");

-- CreateIndex
CREATE UNIQUE INDEX "warmup_stage_plan_id_day_from_key" ON "warmup_stage"("plan_id", "day_from");

-- CreateIndex
CREATE UNIQUE INDEX "contact_email_key" ON "contact"("email");

-- CreateIndex
CREATE UNIQUE INDEX "contact_list_name_key" ON "contact_list"("name");

-- CreateIndex
CREATE INDEX "list_membership_contact_id_idx" ON "list_membership"("contact_id");

-- CreateIndex
CREATE INDEX "import_job_status_created_at_idx" ON "import_job"("status", "created_at");

-- CreateIndex
CREATE INDEX "import_row_error_import_job_id_row_number_idx" ON "import_row_error"("import_job_id", "row_number");

-- CreateIndex
CREATE INDEX "suppression_reason_created_at_idx" ON "suppression"("reason", "created_at");

-- CreateIndex
CREATE INDEX "template_brand_id_updated_at_idx" ON "template"("brand_id", "updated_at");

-- CreateIndex
CREATE INDEX "campaign_status_scheduled_at_idx" ON "campaign"("status", "scheduled_at");

-- CreateIndex
CREATE INDEX "campaign_brand_id_created_at_idx" ON "campaign"("brand_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_link_campaign_id_position_key" ON "campaign_link"("campaign_id", "position");

-- CreateIndex
CREATE INDEX "message_campaign_id_status_idx" ON "message"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "message_pair_id_injected_at_idx" ON "message"("pair_id", "injected_at");

-- CreateIndex
CREATE INDEX "message_contact_id_idx" ON "message"("contact_id");

-- CreateIndex
CREATE INDEX "message_mta_queue_id_idx" ON "message"("mta_queue_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_campaign_id_contact_id_key" ON "message"("campaign_id", "contact_id");

-- CreateIndex
CREATE INDEX "event_campaign_id_type_occurred_at_idx" ON "event"("campaign_id", "type", "occurred_at");

-- CreateIndex
CREATE INDEX "event_pair_id_occurred_at_idx" ON "event"("pair_id", "occurred_at");

-- CreateIndex
CREATE INDEX "event_message_id_idx" ON "event"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "event_dedupe_key_occurred_at_key" ON "event"("dedupe_key", "occurred_at");

-- CreateIndex
CREATE INDEX "daily_stat_day_idx" ON "daily_stat"("day");

-- AddForeignKey
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_setting" ADD CONSTRAINT "app_setting_updated_by_id_fkey" FOREIGN KEY ("updated_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_domain_id_fkey" FOREIGN KEY ("domain_id") REFERENCES "sending_domain"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_ip_id_fkey" FOREIGN KEY ("ip_id") REFERENCES "sending_ip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_warmup_plan_id_fkey" FOREIGN KEY ("warmup_plan_id") REFERENCES "warmup_plan"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warmup_stage" ADD CONSTRAINT "warmup_stage_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "warmup_plan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "domain_health_snapshot" ADD CONSTRAINT "domain_health_snapshot_pair_id_fkey" FOREIGN KEY ("pair_id") REFERENCES "sending_pair"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_list" ADD CONSTRAINT "contact_list_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_list" ADD CONSTRAINT "contact_list_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "list_membership" ADD CONSTRAINT "list_membership_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "contact_list"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "list_membership" ADD CONSTRAINT "list_membership_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "list_membership" ADD CONSTRAINT "list_membership_import_job_id_fkey" FOREIGN KEY ("import_job_id") REFERENCES "import_job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "contact_list"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_job" ADD CONSTRAINT "import_job_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_row_error" ADD CONSTRAINT "import_row_error_import_job_id_fkey" FOREIGN KEY ("import_job_id") REFERENCES "import_job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suppression" ADD CONSTRAINT "suppression_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template" ADD CONSTRAINT "template_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "template" ADD CONSTRAINT "template_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "template"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_list_id_fkey" FOREIGN KEY ("list_id") REFERENCES "contact_list"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign" ADD CONSTRAINT "campaign_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_link" ADD CONSTRAINT "campaign_link_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_pair_id_fkey" FOREIGN KEY ("pair_id") REFERENCES "sending_pair"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ═════════════════════════ Custom SQL (not generated by Prisma) ═════════════════════════

-- Lowercase / trimmed emails and domains enforced in the database, not just in app code.
ALTER TABLE "user"           ADD CONSTRAINT "user_email_normalized"           CHECK ("email" = lower(btrim("email")));
ALTER TABLE "contact"        ADD CONSTRAINT "contact_email_normalized"        CHECK ("email" = lower(btrim("email")));
ALTER TABLE "suppression"    ADD CONSTRAINT "suppression_email_normalized"    CHECK ("email" = lower(btrim("email")));
ALTER TABLE "sending_domain" ADD CONSTRAINT "sending_domain_name_normalized"  CHECK ("name"  = lower(btrim("name")));

-- Sanity checks Prisma cannot express.
ALTER TABLE "warmup_stage" ADD CONSTRAINT "warmup_stage_range"  CHECK ("day_from" >= 1 AND ("day_to" IS NULL OR "day_to" >= "day_from") AND "daily_cap" > 0);
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_number" CHECK ("number" >= 1);
ALTER TABLE "sending_pair" ADD CONSTRAINT "sending_pair_cap"    CHECK ("cap_override" IS NULL OR "cap_override" >= 0);
ALTER TABLE "campaign"     ADD CONSTRAINT "campaign_send_window" CHECK (
  ("send_window_start" IS NULL AND "send_window_end" IS NULL)
  OR ("send_window_start" BETWEEN 0 AND 1439 AND "send_window_end" BETWEEN 1 AND 1440 AND "send_window_start" <> "send_window_end")
);

-- Event partitions live in their own schema so Prisma introspection/diff never sees them (ADR-0006).
CREATE SCHEMA IF NOT EXISTS "event_partitions";

-- Creates one monthly partition per month in [from_month, to_month] (inclusive). Idempotent.
CREATE OR REPLACE FUNCTION ensure_event_partitions(from_month date, to_month date)
RETURNS integer
LANGUAGE plpgsql
AS $$
DECLARE
  m       date := date_trunc('month', from_month)::date;
  last_m  date := date_trunc('month', to_month)::date;
  created integer := 0;
  part    text;
BEGIN
  WHILE m <= last_m LOOP
    part := format('event_%s', to_char(m, 'YYYY_MM'));
    IF to_regclass(format('event_partitions.%I', part)) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE event_partitions.%I PARTITION OF public.event FOR VALUES FROM (%L) TO (%L)',
        part, to_char(m, 'YYYY-MM-DD') || ' 00:00:00+00', to_char((m + interval '1 month')::date, 'YYYY-MM-DD') || ' 00:00:00+00'
      );
      created := created + 1;
    END IF;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END;
$$;

-- Initial window: 3 months back (seed data, late events) to 2 months ahead.
SELECT ensure_event_partitions(
  (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '3 months')::date,
  (date_trunc('month', now() AT TIME ZONE 'UTC') + interval '2 months')::date
);
