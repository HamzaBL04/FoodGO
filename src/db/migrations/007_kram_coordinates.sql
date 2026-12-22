-- ADR-0009, corrected 22 Dec 2026: migrations 005 and 006 placed the service
-- area in central Tunis (around Avenue Mohamed V). The real Lac 3 / Zone
-- Industrielle Le Kram is about 10 km east, so real positions there were
-- refused. This moves the demo places and the allowed box. Pins remain
-- approximate. The box is the same as in src/domain/geo.js.

-- Positions live 2 hours at most and the old ones are in the wrong place, so
-- the table is rebuilt empty with the right CHECK.
DROP TABLE IF EXISTS delivery_location_ping;
CREATE TABLE delivery_location_ping (
  ping_id            TEXT PRIMARY KEY,
  assignment_id      TEXT NOT NULL REFERENCES delivery_assignment(assignment_id),
  delivery_person_id TEXT NOT NULL REFERENCES delivery_person(delivery_person_id),
  latitude           REAL NOT NULL CHECK (latitude BETWEEN 36.82 AND 36.85),
  longitude          REAL NOT NULL CHECK (longitude BETWEEN 10.28 AND 10.32),
  accuracy_m         REAL,
  recorded_at        TEXT NOT NULL
);
CREATE INDEX idx_ping_assignment_time
  ON delivery_location_ping (assignment_id, recorded_at DESC);

-- A place with no known position gets none: no map is better than a wrong pin.
UPDATE restaurant SET latitude = NULL, longitude = NULL
  WHERE longitude < 10.28;
UPDATE organization SET latitude = NULL, longitude = NULL
  WHERE longitude < 10.28;

UPDATE restaurant SET latitude = 36.8368, longitude = 10.3045 WHERE name = 'Dar Lella';
UPDATE restaurant SET latitude = 36.8335, longitude = 10.3115 WHERE name = 'Kram Snack';
UPDATE organization SET latitude = 36.8390, longitude = 10.2983 WHERE name = 'Lac 3 Business Tower';
UPDATE organization SET latitude = 36.8340, longitude = 10.3030 WHERE name = 'Lac 3 Tech Hub';
UPDATE organization SET latitude = 36.8318, longitude = 10.3062 WHERE name = 'Kram Textile Works';

-- Orders keep a copy of their destination, so the wrong copies move too.
UPDATE orders SET
  destination_lat = (SELECT g.latitude FROM customer c JOIN organization g ON g.organization_id = c.organization_id
                     WHERE c.customer_id = orders.customer_id),
  destination_lng = (SELECT g.longitude FROM customer c JOIN organization g ON g.organization_id = c.organization_id
                     WHERE c.customer_id = orders.customer_id),
  destination_source = 'WORKPLACE'
  WHERE destination_lng < 10.28;
