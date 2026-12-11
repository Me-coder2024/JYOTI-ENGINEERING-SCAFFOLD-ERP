-- Adding a site must not overwrite billing metadata or invalidate a saved draft.
DROP TRIGGER rental_customer_ledger ON customers;
CREATE TRIGGER rental_customer_ledger AFTER INSERT OR UPDATE OF name,address,gst_no,state_code ON customers
 FOR EACH ROW EXECUTE FUNCTION rental_customer_ledger_sync();
