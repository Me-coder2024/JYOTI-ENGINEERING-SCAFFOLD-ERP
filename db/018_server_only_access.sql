-- These records are consumed by the authenticated ERP server only. Existing
-- companies in other schemas already revoke all direct client access.
DO $access$
DECLARE client_role text;
BEGIN
 IF current_schema() <> 'public' THEN RETURN; END IF;
 REVOKE ALL ON TABLE public.erp_companies, public.erp_company_members,
    public.rental_movement_revisions, public.rental_export_formats FROM PUBLIC;
 REVOKE ALL ON SEQUENCE public.rental_movement_revisions_id_seq,
    public.rental_challan_number_seq FROM PUBLIC;
 FOR client_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
   EXECUTE format('REVOKE ALL ON TABLE public.erp_companies, public.erp_company_members,
      public.rental_movement_revisions, public.rental_export_formats FROM %I',client_role);
   EXECUTE format('REVOKE ALL ON SEQUENCE public.rental_movement_revisions_id_seq,
      public.rental_challan_number_seq FROM %I',client_role);
 END LOOP;
END
$access$;
