CREATE TABLE accounts (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  phone text,
  upi_id text,
  google_sub text UNIQUE
);
--> statement-breakpoint
CREATE TABLE sessions (
  digest text PRIMARY KEY,
  account_id text NOT NULL REFERENCES accounts(id),
  expires_at text NOT NULL
);
--> statement-breakpoint
CREATE TABLE groups (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  name text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  currency text NOT NULL DEFAULT 'INR',
  default_split text
);
--> statement-breakpoint
CREATE TABLE memberships (
  group_id text NOT NULL REFERENCES groups(id),
  account_id text NOT NULL REFERENCES accounts(id),
  role text NOT NULL CHECK (role IN ('admin', 'member')),
  active integer NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  PRIMARY KEY (group_id, account_id)
);
--> statement-breakpoint
CREATE TABLE invites (
  digest text PRIMARY KEY,
  group_id text NOT NULL REFERENCES groups(id),
  expires_at text NOT NULL
);
--> statement-breakpoint
CREATE TABLE expenses (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  group_id text NOT NULL,
  creator_id text NOT NULL,
  title text NOT NULL,
  date text NOT NULL,
  total integer NOT NULL CHECK (total <> 0),
  mode text NOT NULL CHECK (mode IN ('equal', 'exact', 'percentage', 'shares', 'adjustment', 'itemized')),
  payers text NOT NULL,
  participants text NOT NULL,
  allocations text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at text,
  revision integer NOT NULL DEFAULT 1,
  receipt_id text,
  items text NOT NULL DEFAULT '[]',
  tax integer NOT NULL DEFAULT 0,
  tip integer NOT NULL DEFAULT 0,
  discount integer NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'INR',
  conversion_id text REFERENCES currency_conversions(id),
  category text NOT NULL DEFAULT 'Uncategorized',
  FOREIGN KEY (group_id, receipt_id) REFERENCES receipts(group_id, id),
  FOREIGN KEY (group_id, creator_id) REFERENCES memberships(group_id, account_id)
);
--> statement-breakpoint
CREATE TABLE repayments (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  group_id text NOT NULL,
  creator_id text NOT NULL,
  from_id text NOT NULL,
  to_id text NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  date text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at text,
  currency text NOT NULL DEFAULT 'INR',
  conversion_id text REFERENCES currency_conversions(id),
  CHECK (from_id <> to_id),
  FOREIGN KEY (group_id, creator_id) REFERENCES memberships(group_id, account_id),
  FOREIGN KEY (group_id, from_id) REFERENCES memberships(group_id, account_id),
  FOREIGN KEY (group_id, to_id) REFERENCES memberships(group_id, account_id)
);
--> statement-breakpoint
CREATE INDEX memberships_account ON memberships (account_id);
--> statement-breakpoint
CREATE INDEX expenses_group ON expenses (group_id, date DESC) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX repayments_group ON repayments (group_id, date DESC) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE INDEX sessions_expiry ON sessions (expires_at);
--> statement-breakpoint
CREATE TABLE receipts (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  group_id text NOT NULL REFERENCES groups(id),
  creator_id text NOT NULL REFERENCES accounts(id),
  mime text NOT NULL CHECK (mime IN ('image/png', 'image/jpeg')),
  UNIQUE (group_id, id)
);
--> statement-breakpoint
CREATE TABLE comments (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  expense_id text NOT NULL REFERENCES expenses(id),
  creator_id text NOT NULL REFERENCES accounts(id),
  text text NOT NULL,
  mentions text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
--> statement-breakpoint
CREATE TABLE notifications (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  account_id text NOT NULL REFERENCES accounts(id),
  comment_id text NOT NULL REFERENCES comments(id),
  read_at text
);
--> statement-breakpoint
CREATE INDEX comments_expense ON comments (expense_id, created_at, id);
--> statement-breakpoint
CREATE INDEX notifications_account ON notifications (account_id);
--> statement-breakpoint
CREATE TABLE expense_history (
  expense_id text NOT NULL REFERENCES expenses(id),
  revision integer NOT NULL,
  action text NOT NULL,
  snapshot text NOT NULL,
  changed_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (expense_id, revision)
);
--> statement-breakpoint
CREATE TABLE write_requests (
  account_id text NOT NULL REFERENCES accounts(id),
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response text,
  PRIMARY KEY (account_id, request_key)
);
--> statement-breakpoint
CREATE TABLE recurring_expenses (
  expense_id text PRIMARY KEY REFERENCES expenses(id),
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  anchor text NOT NULL,
  next_occurrence integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE currency_conversions (
  id text PRIMARY KEY DEFAULT (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-8' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  group_id text NOT NULL REFERENCES groups(id),
  creator_id text NOT NULL REFERENCES accounts(id),
  from_currency text NOT NULL,
  to_currency text NOT NULL,
  rate text NOT NULL,
  source text NOT NULL,
  date text NOT NULL,
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (from_currency <> to_currency)
);
--> statement-breakpoint
CREATE TABLE fairshare_revision (
  id integer PRIMARY KEY CHECK (id = 1),
  revision integer NOT NULL CONSTRAINT fairshare_current_revision CHECK (revision >= 0)
);
--> statement-breakpoint
CREATE TABLE oauth_flows (
  digest text PRIMARY KEY,
  nonce text NOT NULL,
  verifier text NOT NULL,
  return_path text NOT NULL,
  expires_at text NOT NULL
);
--> statement-breakpoint
CREATE TABLE oauth_profiles (
  digest text PRIMARY KEY,
  google_sub text NOT NULL,
  email text NOT NULL,
  name text NOT NULL,
  expires_at text NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER expense_audit_create AFTER INSERT ON expenses
BEGIN
  INSERT INTO expense_history (expense_id, revision, action, snapshot)
    VALUES (new.id, new.revision, 'create', json_object(
      'id', new.id,
      'group_id', new.group_id,
      'creator_id', new.creator_id,
      'title', new.title,
      'date', new.date,
      'total', new.total,
      'mode', new.mode,
      'payers', json(new.payers),
      'participants', json(new.participants),
      'allocations', json(new.allocations),
      'items', json(new.items),
      'tax', new.tax,
      'tip', new.tip,
      'discount', new.discount,
      'created_at', new.created_at,
      'deleted_at', new.deleted_at,
      'receipt_id', new.receipt_id,
      'revision', new.revision,
      'currency', new.currency,
      'conversion_id', new.conversion_id,
      'category', new.category
    ));
END;
--> statement-breakpoint
CREATE TRIGGER expense_audit_update AFTER UPDATE ON expenses
WHEN new.revision = old.revision
BEGIN
  UPDATE expenses SET revision = old.revision + 1 WHERE id = new.id;
  INSERT INTO expense_history (expense_id, revision, action, snapshot)
    VALUES (new.id, old.revision + 1,
      CASE WHEN old.deleted_at IS NULL AND new.deleted_at IS NOT NULL THEN 'delete'
           WHEN old.conversion_id IS NOT new.conversion_id THEN 'convert'
           ELSE 'edit' END, json_object(
      'id', new.id,
      'group_id', new.group_id,
      'creator_id', new.creator_id,
      'title', new.title,
      'date', new.date,
      'total', new.total,
      'mode', new.mode,
      'payers', json(new.payers),
      'participants', json(new.participants),
      'allocations', json(new.allocations),
      'items', json(new.items),
      'tax', new.tax,
      'tip', new.tip,
      'discount', new.discount,
      'created_at', new.created_at,
      'deleted_at', new.deleted_at,
      'receipt_id', new.receipt_id,
      'revision', old.revision + 1,
      'currency', new.currency,
      'conversion_id', new.conversion_id,
      'category', new.category
    ));
END;
