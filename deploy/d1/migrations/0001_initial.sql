-- Generated from the Prisma schema. Review before applying to D1.

PRAGMA foreign_keys = ON;

CREATE TABLE "users" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "email" TEXT NOT NULL UNIQUE,
  "firebase_uid" TEXT UNIQUE,
  "password_hash" TEXT NOT NULL,
  "recovery_key_hash" TEXT UNIQUE,
  "recovery_key_last4" TEXT,
  "recovery_key_created_at" TEXT,
  "api_key_2fa_enabled" INTEGER NOT NULL DEFAULT 0 CHECK ("api_key_2fa_enabled" IN (0, 1)),
  "api_key_2fa_updated_at" TEXT,
  "name" TEXT,
  "role" TEXT NOT NULL DEFAULT 'ADVERTISER' CHECK ("role" IN ('ADMIN', 'ADVERTISER', 'PUBLISHER')),
  "is_active" INTEGER NOT NULL DEFAULT 1 CHECK ("is_active" IN (0, 1)),
  "token_version" INTEGER NOT NULL DEFAULT 0,
  "terms_accepted" INTEGER NOT NULL DEFAULT 0 CHECK ("terms_accepted" IN (0, 1)),
  "privacy_accepted" INTEGER NOT NULL DEFAULT 0 CHECK ("privacy_accepted" IN (0, 1)),
  "cookie_policy_accepted" INTEGER NOT NULL DEFAULT 0 CHECK ("cookie_policy_accepted" IN (0, 1)),
  "policy_version" TEXT,
  "policies_accepted_at" TEXT,
  "cookie_personalization_opt_in" INTEGER NOT NULL DEFAULT 0 CHECK ("cookie_personalization_opt_in" IN (0, 1)),
  "gdpr_consent" INTEGER NOT NULL DEFAULT 0 CHECK ("gdpr_consent" IN (0, 1)),
  "ccpa_do_not_sell" INTEGER NOT NULL DEFAULT 0 CHECK ("ccpa_do_not_sell" IN (0, 1)),
  "wallet_balance" REAL NOT NULL DEFAULT 0,
  "ad_credit_balance" REAL NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL
);

CREATE INDEX "users_email_idx" ON "users" ("email");

CREATE INDEX "users_role_idx" ON "users" ("role");

CREATE TABLE "publishers" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "website_url" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "sitemap_url" TEXT,
  "integration_code" TEXT,
  "requested_daily_ads" INTEGER,
  "terms_accepted" INTEGER NOT NULL DEFAULT 0 CHECK ("terms_accepted" IN (0, 1)),
  "terms_version" TEXT,
  "terms_accepted_at" TEXT,
  "data_policy_accepted_at" TEXT,
  "domain_verified" INTEGER NOT NULL DEFAULT 0 CHECK ("domain_verified" IN (0, 1)),
  "domain_auto_verified" INTEGER NOT NULL DEFAULT 0 CHECK ("domain_auto_verified" IN (0, 1)),
  "domain_last_verified_at" TEXT,
  "verification_token" TEXT,
  "verification_method" TEXT,
  "verification_requested_at" TEXT,
  "sitemap_policy_verified" INTEGER NOT NULL DEFAULT 0 CHECK ("sitemap_policy_verified" IN (0, 1)),
  "sitemap_policy_note" TEXT,
  "integration_snippet_verified" INTEGER NOT NULL DEFAULT 0 CHECK ("integration_snippet_verified" IN (0, 1)),
  "integration_snippet_checked_at" TEXT,
  "final_verification_checked_at" TEXT,
  "auto_verification_checked_at" TEXT,
  "auto_verification_note" TEXT,
  "verified_at" TEXT,
  "is_archived" INTEGER NOT NULL DEFAULT 0 CHECK ("is_archived" IN (0, 1)),
  "archived_at" TEXT,
  "archive_reason" TEXT,
  "retention_until" TEXT,
  "archived_snapshot" TEXT CHECK ("archived_snapshot" IS NULL OR json_valid("archived_snapshot")),
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'BANNED')),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "publishers_status_idx" ON "publishers" ("status");

CREATE INDEX "publishers_user_id_idx" ON "publishers" ("user_id");

CREATE INDEX "publishers_domain_idx" ON "publishers" ("domain");

CREATE INDEX "publishers_integration_code_idx" ON "publishers" ("integration_code");

CREATE INDEX "publishers_is_archived_idx" ON "publishers" ("is_archived");

CREATE INDEX "publishers_retention_until_idx" ON "publishers" ("retention_until");

CREATE UNIQUE INDEX "publishers_user_id_domain_unique" ON "publishers" ("user_id", "domain");

CREATE TABLE "ad_units" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "publisher_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "size" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'GENERAL' CHECK ("category" IN ('GENERAL', 'TECH', 'FINANCE', 'GAMING', 'NEWS', 'EDUCATION', 'ENTERTAINMENT', 'LIFESTYLE', 'HEALTH', 'TRAVEL', 'SPORTS', 'AUTOMOTIVE', 'ECOMMERCE', 'FOOD', 'REAL_ESTATE', 'JOBS', 'SOCIAL', 'OTT', 'MUSIC', 'UTILITY', 'PRODUCTIVITY', 'FITNESS', 'SHOPPING', 'SAAS')),
  "platform" TEXT NOT NULL DEFAULT 'WEB' CHECK ("platform" IN ('WEB', 'APP')),
  "placement" TEXT,
  "display_preferences" TEXT CHECK ("display_preferences" IS NULL OR json_valid("display_preferences")),
  "ads_per_page" INTEGER NOT NULL DEFAULT 1,
  "creative_preference" TEXT NOT NULL DEFAULT 'BOTH' CHECK ("creative_preference" IN ('IMAGE_ONLY', 'IMAGE_WITH_LINK', 'BOTH')),
  "delivery_mode" TEXT NOT NULL DEFAULT 'IMMEDIATE' CHECK ("delivery_mode" IN ('IMMEDIATE', 'SCHEDULED')),
  "refresh_interval_seconds" INTEGER NOT NULL DEFAULT 0,
  "active_from" TEXT,
  "active_until" TEXT,
  "code_snippet" TEXT NOT NULL,
  "is_active" INTEGER NOT NULL DEFAULT 1 CHECK ("is_active" IN (0, 1)),
  "is_archived" INTEGER NOT NULL DEFAULT 0 CHECK ("is_archived" IN (0, 1)),
  "archived_at" TEXT,
  "archive_reason" TEXT,
  "retention_until" TEXT,
  "archived_snapshot" TEXT CHECK ("archived_snapshot" IS NULL OR json_valid("archived_snapshot")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("publisher_id") REFERENCES "publishers" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ad_units_publisher_id_idx" ON "ad_units" ("publisher_id");

CREATE INDEX "ad_units_is_active_idx" ON "ad_units" ("is_active");

CREATE INDEX "ad_units_category_idx" ON "ad_units" ("category");

CREATE INDEX "ad_units_platform_idx" ON "ad_units" ("platform");

CREATE INDEX "ad_units_delivery_mode_idx" ON "ad_units" ("delivery_mode");

CREATE INDEX "ad_units_refresh_interval_seconds_idx" ON "ad_units" ("refresh_interval_seconds");

CREATE INDEX "ad_units_active_from_idx" ON "ad_units" ("active_from");

CREATE INDEX "ad_units_active_until_idx" ON "ad_units" ("active_until");

CREATE INDEX "ad_units_is_archived_idx" ON "ad_units" ("is_archived");

CREATE INDEX "ad_units_retention_until_idx" ON "ad_units" ("retention_until");

CREATE TABLE "campaigns" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "advertiser_id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "image_url" TEXT,
  "target_url" TEXT NOT NULL,
  "creative_payload" TEXT CHECK ("creative_payload" IS NULL OR json_valid("creative_payload")),
  "geo_target" TEXT NOT NULL CHECK ("geo_target" IS NULL OR json_valid("geo_target")),
  "category" TEXT NOT NULL DEFAULT 'GENERAL' CHECK ("category" IN ('GENERAL', 'TECH', 'FINANCE', 'GAMING', 'NEWS', 'EDUCATION', 'ENTERTAINMENT', 'LIFESTYLE', 'HEALTH', 'TRAVEL', 'SPORTS', 'AUTOMOTIVE', 'ECOMMERCE', 'FOOD', 'REAL_ESTATE', 'JOBS', 'SOCIAL', 'OTT', 'MUSIC', 'UTILITY', 'PRODUCTIVITY', 'FITNESS', 'SHOPPING', 'SAAS')),
  "platform" TEXT NOT NULL DEFAULT 'WEB' CHECK ("platform" IN ('WEB', 'APP')),
  "device_target" TEXT NOT NULL DEFAULT 'ALL' CHECK ("device_target" IN ('ALL', 'MOBILE', 'DESKTOP', 'TABLET')),
  "budget" REAL NOT NULL DEFAULT 0,
  "spent" REAL NOT NULL DEFAULT 0,
  "bid_amount" REAL NOT NULL DEFAULT 0,
  "billing_model" TEXT NOT NULL DEFAULT 'CPM' CHECK ("billing_model" IN ('CPM', 'CPC')),
  "expected_ctr" REAL,
  "daily_impression_cap" INTEGER,
  "funded_wallet_amount" REAL NOT NULL DEFAULT 0,
  "funded_ad_credit_amount" REAL NOT NULL DEFAULT 0,
  "schedule_mode" TEXT NOT NULL DEFAULT 'ONE_TIME' CHECK ("schedule_mode" IN ('ONE_TIME', 'LONG_RUNNING')),
  "status" TEXT NOT NULL DEFAULT 'DRAFT' CHECK ("status" IN ('DRAFT', 'PENDING', 'ACTIVE', 'PAUSED', 'COMPLETED', 'REJECTED')),
  "ad_size" TEXT NOT NULL DEFAULT '300x250',
  "start_date" TEXT,
  "end_date" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("advertiser_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "campaigns_advertiser_id_idx" ON "campaigns" ("advertiser_id");

CREATE INDEX "campaigns_status_idx" ON "campaigns" ("status");

CREATE INDEX "campaigns_geo_target_idx" ON "campaigns" ("geo_target");

CREATE INDEX "campaigns_category_idx" ON "campaigns" ("category");

CREATE INDEX "campaigns_platform_idx" ON "campaigns" ("platform");

CREATE INDEX "campaigns_device_target_idx" ON "campaigns" ("device_target");

CREATE INDEX "campaigns_bid_amount_sort_Desc__idx" ON "campaigns" ("bid_amount" DESC);

CREATE TABLE "impressions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "ad_unit_id" TEXT NOT NULL,
  "billed_amount" REAL NOT NULL DEFAULT 0,
  "publisher_earnings" REAL NOT NULL DEFAULT 0,
  "platform_fee" REAL NOT NULL DEFAULT 0,
  "ip" TEXT NOT NULL,
  "country" TEXT,
  "user_agent" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("campaign_id") REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("ad_unit_id") REFERENCES "ad_units" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "impressions_campaign_id_idx" ON "impressions" ("campaign_id");

CREATE INDEX "impressions_ad_unit_id_idx" ON "impressions" ("ad_unit_id");

CREATE INDEX "impressions_created_at_idx" ON "impressions" ("created_at");

CREATE INDEX "impressions_ip_idx" ON "impressions" ("ip");

CREATE TABLE "clicks" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "ad_unit_id" TEXT,
  "billed_amount" REAL NOT NULL DEFAULT 0,
  "publisher_earnings" REAL NOT NULL DEFAULT 0,
  "platform_fee" REAL NOT NULL DEFAULT 0,
  "ip" TEXT NOT NULL,
  "country" TEXT,
  "user_agent" TEXT,
  "referer" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("campaign_id") REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("ad_unit_id") REFERENCES "ad_units" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "clicks_campaign_id_idx" ON "clicks" ("campaign_id");

CREATE INDEX "clicks_ad_unit_id_idx" ON "clicks" ("ad_unit_id");

CREATE INDEX "clicks_created_at_idx" ON "clicks" ("created_at");

CREATE INDEX "clicks_ip_idx" ON "clicks" ("ip");

CREATE TABLE "banned_ips" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ip" TEXT NOT NULL UNIQUE,
  "reason" TEXT,
  "banned_by" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX "banned_ips_ip_idx" ON "banned_ips" ("ip");

CREATE TABLE "payment_transactions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" IN ('DEPOSIT', 'WITHDRAWAL', 'ADJUSTMENT')),
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'SUCCESS', 'FAILED', 'CANCELLED', 'EXPIRED')),
  "amount" REAL NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'INR',
  "provider" TEXT,
  "provider_order_id" TEXT,
  "provider_payment_id" TEXT,
  "provider_signature" TEXT,
  "expires_at" TEXT,
  "notes" TEXT CHECK ("notes" IS NULL OR json_valid("notes")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "payment_transactions_user_id_idx" ON "payment_transactions" ("user_id");

CREATE INDEX "payment_transactions_status_idx" ON "payment_transactions" ("status");

CREATE INDEX "payment_transactions_status_expires_at_idx" ON "payment_transactions" ("status", "expires_at");

CREATE INDEX "payment_transactions_provider_order_id_idx" ON "payment_transactions" ("provider_order_id");

CREATE TABLE "payment_methods" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "type" TEXT NOT NULL CHECK ("type" IN ('BANK', 'UPI')),
  "account_holder" TEXT NOT NULL,
  "account_number_last4" TEXT,
  "ifsc" TEXT,
  "upi_id" TEXT,
  "contact_phone" TEXT,
  "cashfree_beneficiary_id" TEXT UNIQUE,
  "is_default" INTEGER NOT NULL DEFAULT 0 CHECK ("is_default" IN (0, 1)),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "payment_methods_user_id_idx" ON "payment_methods" ("user_id");

CREATE INDEX "payment_methods_type_idx" ON "payment_methods" ("type");

CREATE TABLE "account_deletion_requests" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "admin_user_id" TEXT,
  "payout_method_id" TEXT,
  "refund_transaction_id" TEXT,
  "requested_identifier" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING' CHECK ("status" IN ('PENDING', 'PROCESSING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  "wallet_balance_snapshot" REAL NOT NULL DEFAULT 0,
  "ad_credit_balance_snapshot" REAL NOT NULL DEFAULT 0,
  "refund_amount" REAL NOT NULL DEFAULT 0,
  "refund_currency" TEXT NOT NULL DEFAULT 'INR',
  "refund_provider" TEXT,
  "refund_reference_id" TEXT,
  "refund_status" TEXT,
  "payout_method_snapshot" TEXT CHECK ("payout_method_snapshot" IS NULL OR json_valid("payout_method_snapshot")),
  "admin_note" TEXT,
  "requested_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "processing_started_at" TEXT,
  "approved_at" TEXT,
  "rejected_at" TEXT,
  "cancelled_at" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("admin_user_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  FOREIGN KEY ("payout_method_id") REFERENCES "payment_methods" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  FOREIGN KEY ("refund_transaction_id") REFERENCES "payment_transactions" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "account_deletion_requests_user_id_status_idx" ON "account_deletion_requests" ("user_id", "status");

CREATE INDEX "account_deletion_requests_status_created_at_idx" ON "account_deletion_requests" ("status", "created_at");

CREATE INDEX "account_deletion_requests_refund_reference_id_idx" ON "account_deletion_requests" ("refund_reference_id");

CREATE TABLE "audit_logs" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "actor_user_id" TEXT,
  "actor_role" TEXT CHECK ("actor_role" IN ('ADMIN', 'ADVERTISER', 'PUBLISHER')),
  "action" TEXT NOT NULL,
  "entity_type" TEXT,
  "entity_id" TEXT,
  "ip" TEXT,
  "user_agent" TEXT,
  "metadata" TEXT CHECK ("metadata" IS NULL OR json_valid("metadata")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("actor_user_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "audit_logs_actor_user_id_idx" ON "audit_logs" ("actor_user_id");

CREATE INDEX "audit_logs_action_idx" ON "audit_logs" ("action");

CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs" ("entity_type", "entity_id");

CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs" ("created_at");

CREATE TABLE "daily_stats" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "date" TEXT NOT NULL,
  "impressions" INTEGER NOT NULL DEFAULT 0,
  "clicks" INTEGER NOT NULL DEFAULT 0,
  "spent" REAL NOT NULL DEFAULT 0,
  "ctr" REAL NOT NULL DEFAULT 0,
  "ecpm" REAL NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE UNIQUE INDEX "daily_stats_campaign_id_date_unique" ON "daily_stats" ("campaign_id", "date");

CREATE INDEX "daily_stats_campaign_id_idx" ON "daily_stats" ("campaign_id");

CREATE INDEX "daily_stats_date_idx" ON "daily_stats" ("date");

CREATE TABLE "optimizer_decision_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "request_id" TEXT,
  "live_campaign_id" TEXT,
  "shadow_campaign_id" TEXT,
  "ad_unit_id" TEXT,
  "site_code" TEXT,
  "slot" TEXT,
  "country" TEXT,
  "device_target" TEXT,
  "platform" TEXT,
  "selection_mode" TEXT,
  "live_combined_score" REAL,
  "live_rule_score" REAL,
  "live_model_score" REAL,
  "live_predicted_ctr" REAL,
  "live_trust_score" REAL,
  "live_confidence" REAL,
  "shadow_combined_score" REAL,
  "shadow_model_score" REAL,
  "shadow_predicted_ctr" REAL,
  "shadow_trust_score" REAL,
  "shadow_confidence" REAL,
  "candidate_pool_size" INTEGER,
  "shadow_pool_size" INTEGER,
  "shadow_diverged" INTEGER NOT NULL DEFAULT 0 CHECK ("shadow_diverged" IN (0, 1)),
  "metadata" TEXT CHECK ("metadata" IS NULL OR json_valid("metadata")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX "optimizer_decision_events_created_at_idx" ON "optimizer_decision_events" ("created_at");

CREATE INDEX "optimizer_decision_events_live_campaign_id_created_at_idx" ON "optimizer_decision_events" ("live_campaign_id", "created_at");

CREATE INDEX "optimizer_decision_events_shadow_campaign_id_created_at_idx" ON "optimizer_decision_events" ("shadow_campaign_id", "created_at");

CREATE INDEX "optimizer_decision_events_ad_unit_id_created_at_idx" ON "optimizer_decision_events" ("ad_unit_id", "created_at");

CREATE INDEX "optimizer_decision_events_shadow_diverged_created_at_idx" ON "optimizer_decision_events" ("shadow_diverged", "created_at");

CREATE TABLE "optimizer_feedback_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "event_type" TEXT NOT NULL,
  "campaign_id" TEXT,
  "ad_unit_id" TEXT,
  "site_code" TEXT,
  "slot" TEXT,
  "country" TEXT,
  "device_target" TEXT,
  "platform" TEXT,
  "model_variant" TEXT DEFAULT 'live',
  "predicted_ctr" REAL,
  "trust_score" REAL,
  "confidence" REAL,
  "model_score" REAL,
  "billed_amount" REAL,
  "metadata" TEXT CHECK ("metadata" IS NULL OR json_valid("metadata")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX "optimizer_feedback_events_event_type_created_at_idx" ON "optimizer_feedback_events" ("event_type", "created_at");

CREATE INDEX "optimizer_feedback_events_campaign_id_event_type_created_at_idx" ON "optimizer_feedback_events" ("campaign_id", "event_type", "created_at");

CREATE INDEX "optimizer_feedback_events_ad_unit_id_event_type_created_at_idx" ON "optimizer_feedback_events" ("ad_unit_id", "event_type", "created_at");

CREATE INDEX "optimizer_feedback_events_model_variant_event_type_created_at_idx" ON "optimizer_feedback_events" ("model_variant", "event_type", "created_at");

CREATE TABLE "optimizer_model_snapshots" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "model_key" TEXT NOT NULL,
  "model_variant" TEXT NOT NULL DEFAULT 'live',
  "source" TEXT NOT NULL,
  "state_version" INTEGER,
  "events" REAL NOT NULL DEFAULT 0,
  "positives" REAL NOT NULL DEFAULT 0,
  "ctr" REAL NOT NULL DEFAULT 0,
  "bias" REAL NOT NULL DEFAULT 0,
  "weight_count" INTEGER NOT NULL DEFAULT 0,
  "calibration_json" TEXT CHECK ("calibration_json" IS NULL OR json_valid("calibration_json")),
  "health_json" TEXT CHECK ("health_json" IS NULL OR json_valid("health_json")),
  "metadata" TEXT CHECK ("metadata" IS NULL OR json_valid("metadata")),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE INDEX "optimizer_model_snapshots_model_key_created_at_idx" ON "optimizer_model_snapshots" ("model_key", "created_at");

CREATE INDEX "optimizer_model_snapshots_model_variant_created_at_idx" ON "optimizer_model_snapshots" ("model_variant", "created_at");

CREATE INDEX "optimizer_model_snapshots_source_created_at_idx" ON "optimizer_model_snapshots" ("source", "created_at");

CREATE TABLE "support_tickets" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL,
  "reviewed_by_id" TEXT,
  "subject" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'GENERAL',
  "message" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN' CHECK ("status" IN ('OPEN', 'IN_REVIEW', 'RESOLVED', 'CLOSED')),
  "priority" TEXT NOT NULL DEFAULT 'MEDIUM' CHECK ("priority" IN ('LOW', 'MEDIUM', 'HIGH', 'URGENT')),
  "attachment_url" TEXT,
  "attachment_kind" TEXT,
  "attachment_name" TEXT,
  "attachment_size" INTEGER,
  "admin_note" TEXT,
  "metadata" TEXT CHECK ("metadata" IS NULL OR json_valid("metadata")),
  "reviewed_at" TEXT,
  "closed_at" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("reviewed_by_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "support_tickets_user_id_created_at_idx" ON "support_tickets" ("user_id", "created_at");

CREATE INDEX "support_tickets_status_created_at_idx" ON "support_tickets" ("status", "created_at");

CREATE INDEX "support_tickets_priority_created_at_idx" ON "support_tickets" ("priority", "created_at");

CREATE INDEX "support_tickets_reviewed_by_id_created_at_idx" ON "support_tickets" ("reviewed_by_id", "created_at");
