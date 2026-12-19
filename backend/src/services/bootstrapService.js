import { journalLessons } from "../../../shared/academic.mjs";
import { isArchivedStudent } from "../domain/validators.js";
import { hasSubgroupRecords } from "./electiveService.js";
import { schemeMatches } from "../../../shared/grading.mjs";

export function buildBootstrap(c) {
  const {
    db,
    actor,
    currentDate,
    hasRole,
    groupFaculty,
    userFaculty,
    eligibleForAssignment,
    activeInAssignment,
    assignmentGroupIds,
    courseIn,
    catalogFor,
    ownerFaculty,
    ownsAssignment,
    electiveLimitsFor,
    electiveUsage,
    defaultElectiveLimits,
  } = c;
  const own = structuredClone(db);
  own.me = { ...actor, password_hash: undefined };
  own.today = currentDate();
  own.university = db.universities[0];
  delete own.universities;
  delete own.maxIds;
  own.elective_defaults = defaultElectiveLimits;
  delete own.rankings;
  const ownAssignments = db.teaching_assignments.filter((a) => a.teacher_id === actor.user_id);
  const visibleGroupIds = actor.role === "curator" ? actor.curated_group_ids || [] : [actor.group_id];
  const groupStudents = db.users.filter((u) => hasRole(u, "student") && visibleGroupIds.includes(u.group_id)).map((u) => u.user_id);
  const lessonAllowed = (lessonId) => {
    const lesson = db.lessons.find((l) => l.lesson_id === lessonId);
    const assignment = db.teaching_assignments.find((a) => a.assignment_id === lesson?.assignment_id);
    if (actor.role === "teacher") return assignment?.teacher_id === actor.user_id;
    if (actor.role === "curator") return assignment && assignmentGroupIds(assignment).some((groupId) => visibleGroupIds.includes(groupId));
    return false;
  };
  if (actor.role === "student") {
    const rows = db.teaching_assignments.filter((a) => eligibleForAssignment(a, actor.user_id));
    const currentGroup = db.groups.find((group) => group.group_id === actor.group_id);
    own.elective_offerings = db.elective_offerings.flatMap((offering) => {
      const discipline = db.disciplines.find((item) => item.discipline_id === offering.discipline_id);
      const semester = db.semesters.find((item) => item.semester_id === offering.semester_id);
      const course = currentGroup && semester ? courseIn(currentGroup, semester) : null;
      const applied = db.elective_enrollments.some((e) => e.student_id === actor.user_id && e.offering_id === offering.offering_id);
      const offered =
        !isArchivedStudent(actor.student_status) &&
        currentGroup?.status === "active" &&
        discipline?.status === "active" &&
        offering.status !== "cancelled" &&
        offering.department_ids.includes(currentGroup.department_id) &&
        offering.courses.includes(course) &&
        semester.end_date >= own.today;
      if (!offered && !applied) return [];
      return [
        {
          ...offering,
          course,
          can_apply: Boolean(offered && offering.status === "open"),
          catalog:
            db.elective_enrollments.find((e) => e.student_id === actor.user_id && e.offering_id === offering.offering_id)?.catalog ??
            catalogFor(discipline, currentGroup),
          taken: db.elective_enrollments.filter((e) => e.offering_id === offering.offering_id && e.status !== "rejected").length,
        },
      ];
    });
    own.teaching_assignments = rows;
    own.lessons = rows.flatMap((assignment) => journalLessons(db, assignment, actor.user_id));
    const lessonIds = new Set(own.lessons.map((lesson) => lesson.lesson_id));
    own.grades = db.grades.filter((g) => g.student_id === actor.user_id && lessonIds.has(g.lesson_id));
    own.attendance = db.attendance.filter((a) => a.student_id === actor.user_id && lessonIds.has(a.lesson_id));
    own.debts = db.debts.filter((d) => d.student_id === actor.user_id);
    own.elective_enrollments = db.elective_enrollments.filter((e) => e.student_id === actor.user_id);
    own.users = db.users.filter((u) => u.user_id === actor.user_id || hasRole(u, "teacher"));
    own.weight_schemes = db.weight_schemes.filter((w) => rows.some((a) => schemeMatches(db, w, a)));
    const visibleDisciplineIds = new Set([
      ...rows.map((a) => a.discipline_id),
      ...own.elective_offerings.map((offering) => offering.discipline_id),
    ]);
    const studentGroupIds = new Set([actor.group_id, ...rows.flatMap((a) => assignmentGroupIds(a))]);
    own.disciplines = db.disciplines.filter((d) => visibleDisciplineIds.has(d.discipline_id));
    own.my_elective_limits = electiveLimitsFor(actor.group_id);
    own.elective_usage = electiveUsage(actor.user_id);
    own.elective_semester_usage = Object.fromEntries(own.semesters.map((term) => [term.semester_id, electiveUsage(actor.user_id, term.semester_id).total]));
    own.groups = db.groups.filter((g) => studentGroupIds.has(g.group_id));
    own.streams = db.streams.filter((s) => s.group_ids.some((groupId) => studentGroupIds.has(groupId)));
  } else if (actor.role === "teacher") {
    own.teaching_assignments = ownAssignments;
    own.lessons = db.lessons.filter((l) => ownAssignments.some((a) => a.assignment_id === l.assignment_id));
    own.grades = db.grades.filter((g) => lessonAllowed(g.lesson_id));
    own.attendance = db.attendance.filter((a) => lessonAllowed(a.lesson_id));
    own.debts = [];
    own.elective_enrollments = [];
    own.users = db.users.filter(
      (u) => u.user_id === actor.user_id || (hasRole(u, "student") && ownAssignments.some((a) => a.roster_student_ids.includes(u.user_id))),
    );
    own.weight_schemes = db.weight_schemes.filter((w) => ownAssignments.some((a) => schemeMatches(db, w, a)));
    own.assignment_student_ids = Object.fromEntries(
      ownAssignments.map((assignment) => [
        assignment.assignment_id,
        assignment.roster_student_ids.filter((studentId) => activeInAssignment(assignment, studentId)),
      ]),
    );
  } else if (actor.role === "curator") {
    own.teaching_assignments = db.teaching_assignments.filter((a) =>
      assignmentGroupIds(a).some((groupId) => visibleGroupIds.includes(groupId)),
    );
    own.lessons = db.lessons.filter((l) => own.teaching_assignments.some((a) => a.assignment_id === l.assignment_id));
    own.grades = db.grades.filter((g) => groupStudents.includes(g.student_id) && lessonAllowed(g.lesson_id));
    own.attendance = db.attendance.filter((a) => groupStudents.includes(a.student_id) && lessonAllowed(a.lesson_id));
    own.debts = db.debts.filter((d) => groupStudents.includes(d.student_id));
    own.elective_enrollments = [];
    own.users = db.users.filter(
      (u) =>
        u.user_id === actor.user_id ||
        groupStudents.includes(u.user_id) ||
        own.teaching_assignments.some((a) => a.teacher_id === u.user_id) ||
        (hasRole(u, "student") &&
          own.teaching_assignments.some(
            (a) => a.roster_student_ids.includes(u.user_id) && visibleGroupIds.includes(a.student_group_ids[u.user_id]),
          )),
    );
    own.weight_schemes = db.weight_schemes.filter((w) => own.teaching_assignments.some((a) => schemeMatches(db, w, a)));
  } else if (actor.role === "dean") {
    const facultyGroupIds = db.groups.filter((g) => g.faculty === actor.faculty).map((g) => g.group_id);
    own.groups = db.groups.filter((g) => facultyGroupIds.includes(g.group_id));
    own.streams = db.streams.filter((s) => s.group_ids.every((groupId) => facultyGroupIds.includes(groupId)));
    // Власні журнали — повністю; чужі підгрупи вибіркових — лише щодо своїх студентів.
    const ownStudent = (studentId) => facultyGroupIds.includes(db.users.find((u) => u.user_id === studentId)?.group_id);
    const managed = (a) =>
      a.offering_id ? ownsAssignment(a, actor.faculty) : assignmentGroupIds(a).every((groupId) => facultyGroupIds.includes(groupId));
    own.teaching_assignments = db.teaching_assignments.filter(
      (a) => managed(a) || (a.offering_id && a.roster_student_ids.some(ownStudent)),
    );
    const lessonOwner = new Map(own.teaching_assignments.map((a) => [a.assignment_id, managed(a)]));
    own.lessons = db.lessons.filter((l) => lessonOwner.has(l.assignment_id));
    const ownLessons = new Map(own.lessons.map((l) => [l.lesson_id, lessonOwner.get(l.assignment_id)]));
    const visible = (item) => ownLessons.has(item.lesson_id) && (ownLessons.get(item.lesson_id) || ownStudent(item.student_id));
    own.grades = db.grades.filter(visible);
    own.attendance = db.attendance.filter(visible);
    own.debts = db.debts.filter((d) => facultyGroupIds.includes(db.users.find((u) => u.user_id === d.student_id)?.group_id));
    own.elective_enrollments = db.elective_enrollments.filter((e) =>
      facultyGroupIds.includes(db.users.find((u) => u.user_id === e.student_id)?.group_id),
    );
    // Пропозиції власних кафедр та ті, на які подали заявки свої студенти.
    const ownedOffering = (offering) =>
      ownerFaculty(db.disciplines.find((d) => d.discipline_id === offering.discipline_id)) === actor.faculty;
    own.elective_offerings = db.elective_offerings.filter(
      (o) => ownedOffering(o) || own.elective_enrollments.some((e) => e.offering_id === o.offering_id),
    );
    // Учасники вибору для формування підгруп, зокрема студенти інших факультетів.
    own.formation = Object.fromEntries(
      db.elective_offerings.filter(ownedOffering).map((offering) => [
        offering.offering_id,
        db.elective_enrollments
          .filter((e) => e.offering_id === offering.offering_id && e.status !== "rejected")
          .map((e) => {
            const student = db.users.find((u) => u.user_id === e.student_id);
            const group = db.groups.find((g) => g.group_id === student?.group_id);
            const assignment = own.teaching_assignments.find(
              (item) => item.offering_id === offering.offering_id && item.roster_student_ids.includes(e.student_id),
            );
            return {
              student_id: e.student_id,
              placement_locked: Boolean(assignment && hasSubgroupRecords(db, assignment, e.student_id)),
              full_name: student?.full_name,
              group_name: group?.name,
              faculty: group?.faculty,
              status: e.status,
            };
          }),
      ]),
    );
    own.disciplines = db.disciplines.filter(
      (d) =>
        ownerFaculty(d) === actor.faculty ||
        own.teaching_assignments.some((a) => a.discipline_id === d.discipline_id) ||
        own.elective_offerings.some((o) => o.discipline_id === d.discipline_id),
    );
    const subgroupStudents = new Set(
      own.teaching_assignments.filter((a) => a.offering_id && managed(a)).flatMap((a) => a.roster_student_ids),
    );
    own.users = db.users.filter(
      (u) =>
        u.user_id === actor.user_id ||
        userFaculty(u) === actor.faculty ||
        subgroupStudents.has(u.user_id) ||
        own.teaching_assignments.some((a) => a.teacher_id === u.user_id),
    );
    own.weight_schemes = db.weight_schemes.filter((w) => own.teaching_assignments.some((a) => schemeMatches(db, w, a)));
    own.group_promotions = (db.group_promotions || []).filter((promotion) =>
      promotion.group_ids.every((groupId) => facultyGroupIds.includes(groupId)),
    );
    own.graduations = db.graduations.filter((graduation) => graduation.rows.every((row) => facultyGroupIds.includes(row.group_id)));
  } else {
    own.elective_enrollments = [];
  }
  own.elective_limits =
    actor.role === "admin"
      ? db.elective_limits
      : actor.role === "dean"
        ? db.elective_limits.filter((item) => groupFaculty(item.group_id) === actor.faculty)
        : [];
  if (["teacher", "curator"].includes(actor.role)) own.elective_offerings = [];
  if (!["admin", "dean"].includes(actor.role)) own.graduations = [];
  if (!["admin", "dean"].includes(actor.role)) own.group_promotions = [];
  own.notifications = own.notifications.filter((x) => x.user_id === actor.user_id);
  own.grade_history = own.grade_history.filter((h) => own.grades.some((g) => g.grade_id === h.grade_id));
  own.grade_correction_requests = db.grade_correction_requests.filter(
    (request) =>
      actor.role === "admin" ||
      (actor.role === "dean" && userFaculty(db.users.find((user) => user.user_id === request.student_id)) === actor.faculty) ||
      (actor.role === "teacher" && request.requested_by === actor.user_id),
  );
  if (actor.role === "dean") own.audit_logs = db.audit_logs.filter((entry) => entry.faculty === actor.faculty);
  else if (actor.role !== "admin") own.audit_logs = [];
  own.users = own.users.map(({ password_hash, ...user }) => user);
  return { status: 200, data: own };
}
