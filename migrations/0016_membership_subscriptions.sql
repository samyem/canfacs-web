-- CANFACS Life & General Subscription Membership Support
-- Migration 0016: add Square customer/card-on-file and renewal tracking columns to members

ALTER TABLE members ADD COLUMN square_customer_id TEXT;
ALTER TABLE members ADD COLUMN square_card_id TEXT;
ALTER TABLE members ADD COLUMN card_brand TEXT;
ALTER TABLE members ADD COLUMN card_last4 TEXT;
ALTER TABLE members ADD COLUMN card_exp_month INTEGER;
ALTER TABLE members ADD COLUMN card_exp_year INTEGER;
ALTER TABLE members ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 1;
ALTER TABLE members ADD COLUMN renewal_reminder_sent_at TEXT;
ALTER TABLE members ADD COLUMN card_expiry_alert_sent_at TEXT;
