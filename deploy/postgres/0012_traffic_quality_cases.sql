BEGIN;
CREATE TABLE "traffic_quality_cases" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "campaign_id" TEXT NOT NULL UNIQUE REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL CHECK ("status" IN ('OPEN','IN_REVIEW','RESOLVED','DISMISSED')),
  "version" INTEGER NOT NULL CHECK ("version" >= 1),
  "snapshot" TEXT NOT NULL,
  "opened_by" TEXT NOT NULL,
  "updated_by" TEXT NOT NULL,
  "last_event_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "traffic_quality_cases_status_updated_at_idx" ON "traffic_quality_cases" ("status", "updated_at");
CREATE TABLE "traffic_quality_events" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "case_id" TEXT NOT NULL REFERENCES "traffic_quality_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "snapshot" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL,
  UNIQUE ("case_id", "version")
);
COMMIT;
