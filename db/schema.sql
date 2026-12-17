-- E-Invoicing schema for Neon (PostgreSQL 15+). Safe to run more than once.
-- One statement per block, separated by a line containing only "--;;"

CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  trn text,                                  -- 15 digit VAT registration number
  tin text,                                  -- 10 digit TIN (electronic address, scheme 0235)
  legal_id text,                             -- trade licence / EID / passport number
  legal_id_type text NOT NULL DEFAULT 'TL' CHECK (legal_id_type IN ('TL','EID','PAS','CD')),
  address_line text,
  city text,
  emirate text NOT NULL DEFAULT 'DXB',
  country text NOT NULL DEFAULT 'AE',
  email text,
  phone text,
  vat_rate numeric(5,2) NOT NULL DEFAULT 5,
  invoice_prefix text NOT NULL DEFAULT 'INV-',
  credit_note_prefix text NOT NULL DEFAULT 'CN-',
  bank_details text,
  asp_provider text NOT NULL DEFAULT 'mock',
  asp_onboarded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE TABLE IF NOT EXISTS memberships (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin','accountant','viewer')),
  PRIMARY KEY (user_id, company_id)
)
--;;
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code text NOT NULL,
  name text NOT NULL,
  trn text,
  tin text,
  electronic_address text,                   -- normally the TIN, scheme 0235
  address_line text,
  city text,
  emirate text,
  country text NOT NULL DEFAULT 'AE',
  email text,
  payment_terms_days int NOT NULL DEFAULT 30,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
)
--;;
CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  code text NOT NULL,
  description text NOT NULL,
  unit_price numeric(14,4) NOT NULL DEFAULT 0,
  vat_category text NOT NULL DEFAULT 'Standard' CHECK (vat_category IN ('Standard','Zero','Exempt','Out of scope')),
  unit_code text NOT NULL DEFAULT 'C62',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
)
--;;
CREATE TABLE IF NOT EXISTS doc_sequences (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_type text NOT NULL CHECK (doc_type IN ('INVOICE','CREDIT_NOTE')),
  next_no bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (company_id, doc_type)
)
--;;
CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  doc_type text NOT NULL DEFAULT 'INVOICE' CHECK (doc_type IN ('INVOICE','CREDIT_NOTE')),
  number text,                               -- assigned when the document is issued (no gaps)
  customer_id uuid NOT NULL REFERENCES customers(id),
  original_invoice_id uuid REFERENCES invoices(id),
  issue_date date NOT NULL,
  due_date date,
  currency text NOT NULL DEFAULT 'AED',
  fx_rate numeric(14,6) NOT NULL DEFAULT 1,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SUBMITTED','ASP_VALIDATED','PEPPOL_ROUTED','BUYER_DELIVERED','FTA_REPORTED','FTA_CLEARED','ASP_REJECTED','FTA_REJECTED','CANCELLED')),
  flag_free_zone boolean NOT NULL DEFAULT false,
  flag_deemed_supply boolean NOT NULL DEFAULT false,
  flag_margin_scheme boolean NOT NULL DEFAULT false,
  payment_means text NOT NULL DEFAULT 'bank_transfer' CHECK (payment_means IN ('bank_transfer','cash','cheque','card')),
  notes text,
  net numeric(14,2) NOT NULL DEFAULT 0,
  vat numeric(14,2) NOT NULL DEFAULT 0,
  total numeric(14,2) NOT NULL DEFAULT 0,
  net_aed numeric(14,2) NOT NULL DEFAULT 0,
  vat_aed numeric(14,2) NOT NULL DEFAULT 0,
  total_aed numeric(14,2) NOT NULL DEFAULT 0,
  xml text,                                  -- the legal record once submitted
  xml_sha256 text,
  asp_message_id text,
  status_reason text,                        -- last rejection reason
  version int NOT NULL DEFAULT 1,            -- optimistic lock for concurrent edits
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz
)
--;;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_number_uq ON invoices (company_id, number) WHERE number IS NOT NULL
--;;
CREATE INDEX IF NOT EXISTS invoices_company_date ON invoices (company_id, issue_date DESC)
--;;
CREATE TABLE IF NOT EXISTS invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  item_code text,
  description text NOT NULL,
  qty numeric(14,4) NOT NULL,
  unit_code text NOT NULL DEFAULT 'C62',
  unit_price numeric(14,4) NOT NULL,
  discount numeric(14,2) NOT NULL DEFAULT 0,
  vat_category text NOT NULL CHECK (vat_category IN ('Standard','Zero','Exempt','Out of scope')),
  vat_rate numeric(5,2) NOT NULL,
  net numeric(14,2) NOT NULL,
  vat numeric(14,2) NOT NULL,
  total numeric(14,2) NOT NULL
)
--;;
CREATE INDEX IF NOT EXISTS invoice_lines_invoice ON invoice_lines (invoice_id, line_no)
--;;
CREATE TABLE IF NOT EXISTS payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  paid_on date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL DEFAULT 'bank_transfer',
  reference text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  spent_on date NOT NULL,
  supplier text NOT NULL,
  supplier_trn text,
  category text NOT NULL DEFAULT 'Other',
  description text,
  net numeric(14,2) NOT NULL,
  vat_category text NOT NULL DEFAULT 'Standard' CHECK (vat_category IN ('Standard','Zero','Exempt','Out of scope')),
  vat numeric(14,2) NOT NULL DEFAULT 0,
  total numeric(14,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE TABLE IF NOT EXISTS submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  attempt int NOT NULL DEFAULT 1,
  outcome text NOT NULL,                     -- accepted | rejected | error
  http_status int,
  asp_reference text,
  error_code text,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE INDEX IF NOT EXISTS submissions_invoice ON submissions (invoice_id, created_at)
--;;
CREATE UNIQUE INDEX IF NOT EXISTS submissions_idem_accepted ON submissions (idempotency_key) WHERE outcome = 'accepted'
--;;
CREATE TABLE IF NOT EXISTS audit_log (
  id bigserial PRIMARY KEY,
  company_id uuid REFERENCES companies(id) ON DELETE CASCADE,
  user_id uuid,
  user_name text,
  entity text NOT NULL,
  entity_id text,
  action text NOT NULL,
  detail jsonb,
  at timestamptz NOT NULL DEFAULT now()
)
--;;
CREATE INDEX IF NOT EXISTS audit_company_at ON audit_log (company_id, at DESC)
--;;
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log (entity, entity_id)
