ALTER TABLE assignment_roster ADD COLUMN learning_from date;

WITH candidates AS (
  SELECT DISTINCT ON (s.university_id) s.semester_id
  FROM semesters s
  WHERE NOT EXISTS (
    SELECT 1 FROM semesters current_term
    WHERE current_term.university_id = s.university_id AND current_term.is_current
  )
  ORDER BY s.university_id,
    CASE
      WHEN (now() AT TIME ZONE 'Europe/Kyiv')::date BETWEEN s.start_date AND s.end_date THEN 0
      WHEN s.start_date > (now() AT TIME ZONE 'Europe/Kyiv')::date THEN 1
      ELSE 2
    END,
    CASE WHEN s.start_date > (now() AT TIME ZONE 'Europe/Kyiv')::date THEN s.start_date END,
    s.start_date DESC, s.semester_id
)
UPDATE semesters s SET is_current = true
FROM candidates c WHERE s.semester_id = c.semester_id;

WITH duplicates AS (
  SELECT semester_id, row_number() OVER (
    PARTITION BY university_id
    ORDER BY ((now() AT TIME ZONE 'Europe/Kyiv')::date BETWEEN start_date AND end_date) DESC,
      start_date DESC, semester_id
  ) AS position
  FROM semesters WHERE is_current
)
UPDATE semesters s SET is_current = false
FROM duplicates d WHERE s.semester_id = d.semester_id AND d.position > 1;

CREATE UNIQUE INDEX semesters_one_current_per_university ON semesters (university_id) WHERE is_current;
