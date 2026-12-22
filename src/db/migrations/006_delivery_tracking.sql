-- ADR-0009 (GPS delivery tracking): courier location pings belong to the
-- delivery assignment, never to the customer record. The CHECK enforces the
-- Lac 3 / Zone Industrielle Le Kram bounding box (src/domain/geo.js) even if
-- a caller bypasses the component. Old pings are pruned after each delivery
-- (NFR-03 privacy).
CREATE TABLE IF NOT EXISTS delivery_location_ping (
  ping_id            TEXT PRIMARY KEY,
  assignment_id      TEXT NOT NULL REFERENCES delivery_assignment(assignment_id),
  delivery_person_id TEXT NOT NULL REFERENCES delivery_person(delivery_person_id),
  latitude           REAL NOT NULL CHECK (latitude BETWEEN 36.78 AND 36.85),
  longitude          REAL NOT NULL CHECK (longitude BETWEEN 10.15 AND 10.28),
  accuracy_m         REAL,
  recorded_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ping_assignment_time
  ON delivery_location_ping (assignment_id, recorded_at DESC);
