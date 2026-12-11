ALTER TABLE movements ADD COLUMN rate_pending boolean NOT NULL DEFAULT false;
ALTER TABLE movements ADD CONSTRAINT movement_pending_rate CHECK (NOT rate_pending OR (type='DISPATCH' AND rental_rate IS NULL));
CREATE INDEX movements_customer_rate_lookup ON movements(customer_id,item_id,date DESC,created_at DESC) WHERE type='DISPATCH' AND rental_rate IS NOT NULL;
