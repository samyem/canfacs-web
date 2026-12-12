-- CANFACS Membership Payments & VIP Honor Code Support
-- Migration 0015: add membership payment columns to members and create membership_payments table

ALTER TABLE members ADD COLUMN membership_type TEXT NOT NULL DEFAULT 'regular';
ALTER TABLE members ADD COLUMN membership_fee_status TEXT NOT NULL DEFAULT 'unpaid';
ALTER TABLE members ADD COLUMN membership_paid_at TEXT;
ALTER TABLE members ADD COLUMN membership_expires_at TEXT;
ALTER TABLE members ADD COLUMN square_payment_id TEXT;
ALTER TABLE members ADD COLUMN square_receipt_url TEXT;

CREATE TABLE IF NOT EXISTS membership_payments (
    id TEXT PRIMARY KEY,
    member_id TEXT NOT NULL,
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CAD',
    payment_method TEXT NOT NULL,
    square_payment_id TEXT,
    receipt_url TEXT,
    period_start TEXT NOT NULL,
    period_end TEXT,
    status TEXT NOT NULL DEFAULT 'completed',
    created_at TEXT NOT NULL,
    FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_membership_payments_member_id ON membership_payments(member_id);
