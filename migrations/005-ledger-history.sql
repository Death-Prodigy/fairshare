ALTER TABLE expenses ADD COLUMN revision integer NOT NULL DEFAULT 1;

CREATE TABLE expense_history (
  expense_id uuid NOT NULL REFERENCES expenses(id),
  revision integer NOT NULL,
  action text NOT NULL,
  snapshot jsonb NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (expense_id, revision)
);

INSERT INTO expense_history (expense_id, revision, action, snapshot, changed_at)
SELECT id, revision, 'create', to_jsonb(expenses), created_at FROM expenses;

CREATE FUNCTION advance_expense_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$;

CREATE FUNCTION record_expense_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO expense_history (expense_id, revision, action, snapshot)
  VALUES (NEW.id, NEW.revision, CASE
    WHEN TG_OP = 'INSERT' THEN 'create'
    WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN 'delete'
    ELSE 'edit'
  END, to_jsonb(NEW));
  RETURN NULL;
END;
$$;

CREATE TRIGGER expense_revision BEFORE UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION advance_expense_revision();

CREATE TRIGGER expense_audit AFTER INSERT OR UPDATE ON expenses
FOR EACH ROW EXECUTE FUNCTION record_expense_history();

CREATE TABLE write_requests (
  account_id uuid NOT NULL REFERENCES accounts(id),
  request_key uuid NOT NULL,
  fingerprint text NOT NULL,
  response jsonb,
  PRIMARY KEY (account_id, request_key)
);

CREATE TABLE recurring_expenses (
  expense_id uuid PRIMARY KEY REFERENCES expenses(id),
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  anchor date NOT NULL,
  next_occurrence integer NOT NULL DEFAULT 1
);
