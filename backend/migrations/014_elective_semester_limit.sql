ALTER TABLE elective_limits
  ADD COLUMN max_disciplines_per_semester integer
  CHECK (max_disciplines_per_semester BETWEEN 0 AND 30);
