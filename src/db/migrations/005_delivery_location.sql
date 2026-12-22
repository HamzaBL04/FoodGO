-- ADR-0009 (GPS delivery tracking): anchors for the one service area
-- (Lac 3 / Zone Industrielle Le Kram). Restaurants and workplaces carry
-- coordinates for the demo; an order snapshots its destination at checkout
-- (D-04) so changing a workplace later never moves a live delivery.
-- Coordinates are validated against the service-area bounding box in
-- src/domain/geo.js and, as a second line of defence, in migration 006.
ALTER TABLE restaurant ADD COLUMN latitude REAL;
ALTER TABLE restaurant ADD COLUMN longitude REAL;
ALTER TABLE organization ADD COLUMN latitude REAL;
ALTER TABLE organization ADD COLUMN longitude REAL;
ALTER TABLE orders ADD COLUMN destination_lat REAL;
ALTER TABLE orders ADD COLUMN destination_lng REAL;
ALTER TABLE orders ADD COLUMN destination_source TEXT
  CHECK (destination_source IS NULL OR destination_source IN ('WORKPLACE', 'CUSTOMER_DEVICE'));

-- Backfill rows created before this migration so an existing local database
-- gets anchors inside the service area without needing `npm run seed`.
UPDATE restaurant SET latitude = 36.8072, longitude = 10.1865
  WHERE name = 'Dar Lella' AND latitude IS NULL;
UPDATE restaurant SET latitude = 36.8118, longitude = 10.2265
  WHERE name = 'Kram Snack' AND latitude IS NULL;
UPDATE restaurant SET latitude = 36.8100, longitude = 10.2050
  WHERE service_zone = 'LAC3_ZI_KRAM' AND latitude IS NULL;
UPDATE organization SET latitude = 36.8065, longitude = 10.1815
  WHERE name = 'Lac 3 Business Tower' AND latitude IS NULL;
UPDATE organization SET latitude = 36.8102, longitude = 10.1905
  WHERE name = 'Lac 3 Tech Hub' AND latitude IS NULL;
UPDATE organization SET latitude = 36.8135, longitude = 10.2280
  WHERE name = 'Kram Textile Works' AND latitude IS NULL;
UPDATE organization SET latitude = 36.8100, longitude = 10.2050
  WHERE service_zone = 'LAC3_ZI_KRAM' AND latitude IS NULL;
