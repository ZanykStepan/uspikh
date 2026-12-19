// Кожен запит користувача бачить лише записи свого університету.
export function universityFilters(universityId) {
  const id = Number(universityId);
  if (!Number.isInteger(id)) throw new Error("Некоректний університет");
  const own = `university_id = ${id}`;
  const semesters = `semester_id IN (SELECT semester_id FROM semesters WHERE ${own})`;
  const assignments = `assignment_id IN (SELECT assignment_id FROM teaching_assignments WHERE ${semesters})`;
  const lessons = `lesson_id IN (SELECT lesson_id FROM lessons WHERE ${assignments})`;
  const direct = ["universities", "faculties", "departments", "groups", "users", "streams", "semesters", "disciplines"];
  const history = ["audit_logs", "group_promotions", "graduations"];
  return {
    ...Object.fromEntries([...direct, ...history].map((name) => [name, own])),
    teaching_assignments: semesters,
    weight_schemes: semesters,
    elective_offerings: semesters,
    debts: semesters,
    elective_enrollments: semesters,
    lessons: assignments,
    grades: lessons,
    attendance: lessons,
    grade_correction_requests: lessons,
    grade_history: `grade_id IN (SELECT grade_id FROM grades WHERE ${lessons})`,
    elective_limits: `group_id IN (SELECT group_id FROM groups WHERE ${own})`,
    notifications: `user_id IN (SELECT user_id FROM users WHERE ${own})`,
  };
}
