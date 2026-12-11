ALTER TABLE invoices DROP CONSTRAINT invoices_status_check;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_check CHECK(status IN ('DRAFT','FINAL','DELETED'));
ALTER TABLE invoices ADD COLUMN deleted_at timestamptz;
ALTER TABLE invoices ADD COLUMN deleted_by uuid REFERENCES erp_users(id);
ALTER TABLE invoices ADD COLUMN deletion_reason text;
CREATE OR REPLACE FUNCTION protect_final_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status='FINAL' THEN
  IF TG_OP='UPDATE' AND NEW.status='DELETED' AND NEW.deleted_at IS NOT NULL
   AND NEW.deleted_by IS NOT NULL AND length(trim(NEW.deletion_reason))>=3
   AND (to_jsonb(NEW)-ARRAY['status','deleted_at','deleted_by','deletion_reason']) =
       (to_jsonb(OLD)-ARRAY['status','deleted_at','deleted_by','deletion_reason']) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Final invoices are immutable. Use the recorded invoice deletion action.';
 END IF;
 IF OLD.status='DELETED' THEN RAISE EXCEPTION 'Deleted invoice history is immutable.'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
