ALTER TABLE groups ADD COLUMN currency text NOT NULL DEFAULT 'INR';
ALTER TABLE expenses ADD COLUMN currency text NOT NULL DEFAULT 'INR';
ALTER TABLE repayments ADD COLUMN currency text NOT NULL DEFAULT 'INR';

CREATE TABLE currency_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  creator_id uuid NOT NULL REFERENCES accounts(id),
  from_currency text NOT NULL,
  to_currency text NOT NULL,
  rate text NOT NULL,
  source text NOT NULL,
  date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_currency <> to_currency)
);

ALTER TABLE expenses ADD COLUMN conversion_id uuid REFERENCES currency_conversions(id);
ALTER TABLE repayments ADD COLUMN conversion_id uuid REFERENCES currency_conversions(id);

CREATE OR REPLACE FUNCTION record_expense_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO expense_history (expense_id, revision, action, snapshot)
  VALUES (NEW.id, NEW.revision, CASE
    WHEN TG_OP = 'INSERT' THEN 'create'
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN 'delete'
    WHEN OLD.conversion_id IS DISTINCT FROM NEW.conversion_id THEN 'convert'
    ELSE 'edit'
  END, to_jsonb(NEW));
  RETURN NULL;
END;
$$;
