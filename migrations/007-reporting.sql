ALTER TABLE expenses ADD COLUMN category text NOT NULL DEFAULT 'Uncategorized';
ALTER TABLE groups ADD COLUMN default_split jsonb;
