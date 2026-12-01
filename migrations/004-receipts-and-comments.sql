CREATE TABLE receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES groups(id),
  creator_id uuid NOT NULL REFERENCES accounts(id),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg')),
  image bytea NOT NULL,
  UNIQUE (group_id, id)
);

ALTER TABLE expenses ADD COLUMN receipt_id uuid;
ALTER TABLE expenses ADD FOREIGN KEY (group_id, receipt_id) REFERENCES receipts (group_id, id);

CREATE TABLE comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id uuid NOT NULL REFERENCES expenses(id),
  creator_id uuid NOT NULL REFERENCES accounts(id),
  text text NOT NULL,
  mentions uuid[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id),
  comment_id uuid NOT NULL REFERENCES comments(id),
  read_at timestamptz
);

CREATE INDEX comments_expense ON comments (expense_id, created_at, id);
CREATE INDEX notifications_account ON notifications (account_id);
