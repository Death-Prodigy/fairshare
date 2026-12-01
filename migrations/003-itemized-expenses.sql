ALTER TABLE expenses DROP CONSTRAINT expenses_total_check;
ALTER TABLE expenses ADD CHECK (total <> 0);
ALTER TABLE expenses DROP CONSTRAINT expenses_mode_check;
ALTER TABLE expenses ADD CHECK (mode IN ('equal', 'exact', 'percentage', 'shares', 'adjustment', 'itemized'));
ALTER TABLE expenses ADD COLUMN items jsonb NOT NULL DEFAULT '[]';
ALTER TABLE expenses ADD COLUMN tax integer NOT NULL DEFAULT 0;
ALTER TABLE expenses ADD COLUMN tip integer NOT NULL DEFAULT 0;
ALTER TABLE expenses ADD COLUMN discount integer NOT NULL DEFAULT 0;
