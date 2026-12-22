-- ADR-0008: an order can end without being delivered (CANCELLED, REJECTED,
-- DELIVERY_FAILED). One set of columns records why and when, whichever end
-- state it is. The reason code list lives in src/domain/closeReasons.js.
ALTER TABLE orders ADD COLUMN closed_reason_code TEXT;
ALTER TABLE orders ADD COLUMN closed_reason_note TEXT;
ALTER TABLE orders ADD COLUMN closed_at TEXT;
