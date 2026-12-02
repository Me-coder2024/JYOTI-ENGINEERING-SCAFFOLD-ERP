ALTER TABLE company ADD COLUMN invoice_declaration text NOT NULL DEFAULT '';
-- Preserve the declaration previously printed from the shared terms field.
UPDATE company SET invoice_declaration=COALESCE(terms,'');
