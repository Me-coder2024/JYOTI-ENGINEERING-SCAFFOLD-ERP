-- Global company directory; business tables remain in their own schemas.
CREATE TABLE public.erp_companies (
 id uuid PRIMARY KEY, name text NOT NULL, schema_name text UNIQUE NOT NULL,
 created_by uuid REFERENCES public.erp_users(id), created_at timestamptz NOT NULL DEFAULT now(),
 CHECK(schema_name='public' OR schema_name ~ '^company_[a-f0-9]{32}$')
);
INSERT INTO public.erp_companies(id,name,schema_name) VALUES
 ('00000000-0000-4000-8000-000000000001',COALESCE((SELECT name FROM company WHERE id=1),'Jyoti Engineering'),'public');
CREATE TABLE public.erp_company_members (
 company_id uuid REFERENCES public.erp_companies(id),user_id uuid REFERENCES public.erp_users(id),PRIMARY KEY(company_id,user_id)
);
INSERT INTO public.erp_company_members SELECT '00000000-0000-4000-8000-000000000001',id FROM public.erp_users;
CREATE FUNCTION public.erp_default_company_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO public.erp_company_members(company_id,user_id) VALUES('00000000-0000-4000-8000-000000000001',NEW.id);
 RETURN NEW;
END $$;
CREATE TRIGGER erp_user_default_company AFTER INSERT ON public.erp_users FOR EACH ROW EXECUTE FUNCTION public.erp_default_company_member();
ALTER TABLE public.erp_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.erp_company_members ENABLE ROW LEVEL SECURITY;
