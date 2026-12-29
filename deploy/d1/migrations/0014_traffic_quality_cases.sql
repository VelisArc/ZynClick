CREATE TABLE "traffic_quality_cases" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL UNIQUE REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL CHECK ("status" IN ('OPEN','IN_REVIEW','RESOLVED','DISMISSED')),
  "version" INTEGER NOT NULL CHECK ("version" >= 1),
  "snapshot" TEXT NOT NULL,
  "opened_by" TEXT NOT NULL,
  "updated_by" TEXT NOT NULL,
  "last_event_id" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  "updated_at" TEXT NOT NULL
);

CREATE INDEX "traffic_quality_cases_status_updated_at_idx" ON "traffic_quality_cases" ("status", "updated_at");

CREATE TABLE "traffic_quality_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "case_id" TEXT NOT NULL REFERENCES "traffic_quality_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "note" TEXT NOT NULL,
  "snapshot" TEXT NOT NULL,
  "actor_id" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  UNIQUE ("case_id", "version")
);

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('traffic_quality_cases', 0), ('traffic_quality_events', 0);

CREATE TRIGGER zynclick_traffic_quality_cases_insert AFTER INSERT ON "traffic_quality_cases" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_cases';
END;

CREATE TRIGGER zynclick_traffic_quality_cases_update AFTER UPDATE ON "traffic_quality_cases" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_cases';
END;

CREATE TRIGGER zynclick_traffic_quality_cases_delete AFTER DELETE ON "traffic_quality_cases" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_cases';
END;

CREATE TRIGGER zynclick_traffic_quality_events_insert AFTER INSERT ON "traffic_quality_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_events';
END;

CREATE TRIGGER zynclick_traffic_quality_events_update AFTER UPDATE ON "traffic_quality_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_events';
END;

CREATE TRIGGER zynclick_traffic_quality_events_delete AFTER DELETE ON "traffic_quality_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'traffic_quality_events';
END;
