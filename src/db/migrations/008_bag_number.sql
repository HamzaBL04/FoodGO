-- ADR-0010 (Kitchen Day): each order gets a bag number when the kitchen starts
-- it. The number is per restaurant and day, and is never reused, so a printed
-- label stays right even if another order is rejected.
ALTER TABLE orders ADD COLUMN bag_number INTEGER;

-- Second line of defence behind orderManagement: two bags can never share a
-- number. Partial (started orders only), so the order board keeps using its own
-- index from migration 002.
CREATE UNIQUE INDEX IF NOT EXISTS ux_orders_bag_number
  ON orders (restaurant_id, service_date, bag_number) WHERE bag_number IS NOT NULL;

-- Orders already in the kitchen when this migration runs get their number now.
UPDATE orders SET bag_number = (
  SELECT COUNT(*) FROM orders e
  WHERE e.restaurant_id = orders.restaurant_id AND e.service_date = orders.service_date
    AND e.status IN ('IN_PREPARATION', 'ASSIGNED')
    AND (e.created_at < orders.created_at OR (e.created_at = orders.created_at AND e.order_id <= orders.order_id))
) WHERE status IN ('IN_PREPARATION', 'ASSIGNED');
