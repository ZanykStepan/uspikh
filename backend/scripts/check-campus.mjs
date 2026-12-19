import assert from "node:assert/strict";
import { campusSeed } from "../src/seed/campus.js";
import { scoreBreakdown } from "../../shared/grading.mjs";

const db = campusSeed();
const students = db.users.filter((user) => user.role === "student");
assert.equal(new Set(db.users.map((user) => user.email)).size, db.users.length);
assert.equal(scoreBreakdown(db, db.teaching_assignments[0], 1).semesterScore, 63.4);
for (const group of db.groups) {
  assert.ok(db.faculties.some((faculty) => faculty.name === group.faculty));
  assert.ok(db.departments.some((department) => department.department_id === group.department_id && department.faculty === group.faculty));
  assert.ok(db.users.some((user) => user.curated_group_ids.includes(group.group_id)));
  assert.ok(students.some((student) => student.group_id === group.group_id));
}
for (const student of students) {
  const subjects = db.teaching_assignments.filter((item) => item.roster_student_ids.includes(student.user_id));
  assert.ok(subjects.length);
  for (const assignment of subjects) {
    assert.ok(assignment.roster_group_ids.includes(student.group_id));
    assert.ok(scoreBreakdown(db, assignment, student.user_id).scheme);
  }
}
for (const grade of db.grades) {
  const lesson = db.lessons.find((item) => item.lesson_id === grade.lesson_id);
  const assignment = db.teaching_assignments.find((item) => item.assignment_id === lesson.assignment_id);
  assert.ok(assignment.roster_student_ids.includes(grade.student_id));
  assert.equal(grade.recorded_by, assignment.teacher_id);
  assert.ok(grade.value >= 0 && grade.value <= lesson.max_score);
}
console.log(`Перевірено студентів: ${students.length}, груп: ${db.groups.length}, оцінок: ${db.grades.length}.`);
