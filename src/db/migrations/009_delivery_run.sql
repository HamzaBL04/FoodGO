-- ADR-0011 (Noon Run): one courier trip groups existing delivery assignments.
-- A run does not replace assignments; single-order delivery (run_id NULL) still works.
CREATE TABLE IF NOT EXISTS delivery_run (
  run_id             TEXT PRIMARY KEY,
  restaurant_id      TEXT NOT NULL REFERENCES restaurant(restaurant_id),
  delivery_person_id TEXT NOT NULL REFERENCES delivery_person(delivery_person_id),
  service_date       TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  started_at         TEXT
);

-- Nullable = single delivery as before. Non-null = part of a Noon Run.
ALTER TABLE delivery_assignment ADD COLUMN run_id TEXT REFERENCES delivery_run(run_id);
ALTER TABLE delivery_assignment ADD COLUMN stop_number INTEGER;

-- Current-run / run lookups by courier and by run.
CREATE INDEX IF NOT EXISTS idx_delivery_run_courier
  ON delivery_run (delivery_person_id, restaurant_id, service_date);
CREATE INDEX IF NOT EXISTS idx_delivery_run_restaurant
  ON delivery_run (restaurant_id, service_date);
CREATE INDEX IF NOT EXISTS idx_delivery_assignment_run
  ON delivery_assignment (run_id, stop_number);
