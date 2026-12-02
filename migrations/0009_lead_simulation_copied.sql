ALTER TABLE visitors ADD COLUMN client_profile TEXT;
ALTER TABLE visitors ADD COLUMN sim_amount REAL;
ALTER TABLE visitors ADD COLUMN sim_term INTEGER;
ALTER TABLE visitors ADD COLUMN sim_installment REAL;

ALTER TABLE deliveries ADD COLUMN client_profile TEXT;
ALTER TABLE deliveries ADD COLUMN sim_amount REAL;
ALTER TABLE deliveries ADD COLUMN sim_term INTEGER;
ALTER TABLE deliveries ADD COLUMN sim_installment REAL;
ALTER TABLE deliveries ADD COLUMN copied_at INTEGER;

CREATE INDEX IF NOT EXISTS deliveries_copied_at ON deliveries(copied_at, created_at DESC);
