CREATE TABLE _zynclick_revision (table_name TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL);

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('users', 0), ('publishers', 0), ('ad_units', 0), ('campaigns', 0), ('impressions', 0), ('clicks', 0), ('banned_ips', 0), ('payment_transactions', 0), ('payment_methods', 0), ('account_deletion_requests', 0), ('audit_logs', 0), ('daily_stats', 0), ('optimizer_decision_events', 0), ('optimizer_feedback_events', 0), ('optimizer_model_snapshots', 0), ('support_tickets', 0);

CREATE TABLE _zynclick_commit_guard (table_name TEXT NOT NULL, expected INTEGER NOT NULL);

CREATE TRIGGER zynclick_guard BEFORE INSERT ON _zynclick_commit_guard BEGIN
    SELECT CASE WHEN NEW.expected IS NOT (SELECT revision FROM _zynclick_revision WHERE table_name = NEW.table_name)
      THEN RAISE(ABORT, 'ZYNCLICK_CONCURRENT_UPDATE') END;
  END;

CREATE TRIGGER zynclick_users_insert AFTER INSERT ON "users" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'users';
  END;

CREATE TRIGGER zynclick_users_update AFTER UPDATE ON "users" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'users';
  END;

CREATE TRIGGER zynclick_users_delete AFTER DELETE ON "users" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'users';
  END;

CREATE TRIGGER zynclick_publishers_insert AFTER INSERT ON "publishers" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'publishers';
  END;

CREATE TRIGGER zynclick_publishers_update AFTER UPDATE ON "publishers" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'publishers';
  END;

CREATE TRIGGER zynclick_publishers_delete AFTER DELETE ON "publishers" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'publishers';
  END;

CREATE TRIGGER zynclick_ad_units_insert AFTER INSERT ON "ad_units" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'ad_units';
  END;

CREATE TRIGGER zynclick_ad_units_update AFTER UPDATE ON "ad_units" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'ad_units';
  END;

CREATE TRIGGER zynclick_ad_units_delete AFTER DELETE ON "ad_units" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'ad_units';
  END;

CREATE TRIGGER zynclick_campaigns_insert AFTER INSERT ON "campaigns" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaigns';
  END;

CREATE TRIGGER zynclick_campaigns_update AFTER UPDATE ON "campaigns" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaigns';
  END;

CREATE TRIGGER zynclick_campaigns_delete AFTER DELETE ON "campaigns" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaigns';
  END;

CREATE TRIGGER zynclick_impressions_insert AFTER INSERT ON "impressions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'impressions';
  END;

CREATE TRIGGER zynclick_impressions_update AFTER UPDATE ON "impressions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'impressions';
  END;

CREATE TRIGGER zynclick_impressions_delete AFTER DELETE ON "impressions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'impressions';
  END;

CREATE TRIGGER zynclick_clicks_insert AFTER INSERT ON "clicks" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'clicks';
  END;

CREATE TRIGGER zynclick_clicks_update AFTER UPDATE ON "clicks" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'clicks';
  END;

CREATE TRIGGER zynclick_clicks_delete AFTER DELETE ON "clicks" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'clicks';
  END;

CREATE TRIGGER zynclick_banned_ips_insert AFTER INSERT ON "banned_ips" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'banned_ips';
  END;

CREATE TRIGGER zynclick_banned_ips_update AFTER UPDATE ON "banned_ips" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'banned_ips';
  END;

CREATE TRIGGER zynclick_banned_ips_delete AFTER DELETE ON "banned_ips" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'banned_ips';
  END;

CREATE TRIGGER zynclick_payment_transactions_insert AFTER INSERT ON "payment_transactions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_transactions';
  END;

CREATE TRIGGER zynclick_payment_transactions_update AFTER UPDATE ON "payment_transactions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_transactions';
  END;

CREATE TRIGGER zynclick_payment_transactions_delete AFTER DELETE ON "payment_transactions" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_transactions';
  END;

CREATE TRIGGER zynclick_payment_methods_insert AFTER INSERT ON "payment_methods" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_methods';
  END;

CREATE TRIGGER zynclick_payment_methods_update AFTER UPDATE ON "payment_methods" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_methods';
  END;

CREATE TRIGGER zynclick_payment_methods_delete AFTER DELETE ON "payment_methods" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'payment_methods';
  END;

CREATE TRIGGER zynclick_account_deletion_requests_insert AFTER INSERT ON "account_deletion_requests" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'account_deletion_requests';
  END;

CREATE TRIGGER zynclick_account_deletion_requests_update AFTER UPDATE ON "account_deletion_requests" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'account_deletion_requests';
  END;

CREATE TRIGGER zynclick_account_deletion_requests_delete AFTER DELETE ON "account_deletion_requests" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'account_deletion_requests';
  END;

CREATE TRIGGER zynclick_audit_logs_insert AFTER INSERT ON "audit_logs" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'audit_logs';
  END;

CREATE TRIGGER zynclick_audit_logs_update AFTER UPDATE ON "audit_logs" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'audit_logs';
  END;

CREATE TRIGGER zynclick_audit_logs_delete AFTER DELETE ON "audit_logs" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'audit_logs';
  END;

CREATE TRIGGER zynclick_daily_stats_insert AFTER INSERT ON "daily_stats" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'daily_stats';
  END;

CREATE TRIGGER zynclick_daily_stats_update AFTER UPDATE ON "daily_stats" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'daily_stats';
  END;

CREATE TRIGGER zynclick_daily_stats_delete AFTER DELETE ON "daily_stats" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'daily_stats';
  END;

CREATE TRIGGER zynclick_optimizer_decision_events_insert AFTER INSERT ON "optimizer_decision_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_decision_events';
  END;

CREATE TRIGGER zynclick_optimizer_decision_events_update AFTER UPDATE ON "optimizer_decision_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_decision_events';
  END;

CREATE TRIGGER zynclick_optimizer_decision_events_delete AFTER DELETE ON "optimizer_decision_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_decision_events';
  END;

CREATE TRIGGER zynclick_optimizer_feedback_events_insert AFTER INSERT ON "optimizer_feedback_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_feedback_events';
  END;

CREATE TRIGGER zynclick_optimizer_feedback_events_update AFTER UPDATE ON "optimizer_feedback_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_feedback_events';
  END;

CREATE TRIGGER zynclick_optimizer_feedback_events_delete AFTER DELETE ON "optimizer_feedback_events" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_feedback_events';
  END;

CREATE TRIGGER zynclick_optimizer_model_snapshots_insert AFTER INSERT ON "optimizer_model_snapshots" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_model_snapshots';
  END;

CREATE TRIGGER zynclick_optimizer_model_snapshots_update AFTER UPDATE ON "optimizer_model_snapshots" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_model_snapshots';
  END;

CREATE TRIGGER zynclick_optimizer_model_snapshots_delete AFTER DELETE ON "optimizer_model_snapshots" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'optimizer_model_snapshots';
  END;

CREATE TRIGGER zynclick_support_tickets_insert AFTER INSERT ON "support_tickets" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_tickets';
  END;

CREATE TRIGGER zynclick_support_tickets_update AFTER UPDATE ON "support_tickets" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_tickets';
  END;

CREATE TRIGGER zynclick_support_tickets_delete AFTER DELETE ON "support_tickets" BEGIN
    UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_tickets';
  END;
