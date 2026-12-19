import { seed } from "./data.js";
import { lessonTypes } from "../domain/academic.js";

const programs = [
  [
    "Факультет комп’ютерних наук",
    "Інтелектуальних систем",
    "КН",
    "Комп’ютерні науки",
    "Алгоритми і структури даних",
    "Машинне навчання",
    "Комп’ютерний зір",
  ],
  ["Факультет комп’ютерних наук", "Кібербезпеки", "КБ", "Кібербезпека", "Комп’ютерні мережі", "Захист інформації", "Управління ризиками"],
  ["Факультет архітектури та дизайну", "Дизайну", "ДЗ", "Дизайн", "Композиція", "Типографіка", "Історія плаката"],
  ["Економічний факультет", "Фінансів", "ФН", "Фінанси", "Фінансовий аналіз", "Статистика", "Основи інвестування"],
  ["Факультет природничих наук", "Екології", "ЕК", "Екологія", "Екологічний моніторинг", "Ґрунтознавство", "Ландшафтна екологія"],
  [
    "Факультет математики та інформатики",
    "Прикладної математики",
    "ПМ",
    "Прикладна математика",
    "Чисельні методи",
    "Теорія ймовірностей",
    "Математичне моделювання",
  ],
];
const surnames = [
  "Бойко",
  "Кравець",
  "Марчук",
  "Мельник",
  "Олійник",
  "Шевчук",
  "Ткачук",
  "Савчук",
  "Ковальчук",
  "Лисенко",
  "Петренко",
  "Коваль",
];
const names = [
  "Ірина",
  "Андрій",
  "Марія",
  "Тарас",
  "Софія",
  "Богдан",
  "Олена",
  "Максим",
  "Юлія",
  "Данило",
  "Аліна",
  "Остап",
  "Ольга",
  "Роман",
];

export function campusSeed() {
  const db = seed();
  const addUser = (role, full_name, faculty, group_id = null) => {
    const user_id = db.users.at(-1).user_id + 1;
    db.users.push({
      user_id,
      full_name,
      role,
      roles: [role],
      group_id,
      faculty,
      email: `demo${user_id}@pnu.edu.ua`,
      status: "active",
      student_status: role === "student" ? "active" : null,
      curated_group_ids: [],
    });
    return db.users.at(-1);
  };
  const addDiscipline = (department_id, name, semester_number, is_elective = false) => {
    const discipline_id = db.disciplines.length + 1;
    db.disciplines.push({
      discipline_id,
      department_id,
      name,
      semester_number,
      is_elective,
      credits: is_elective ? 3 : 4,
      status: "active",
      description: "",
      syllabus_url: "",
    });
    return discipline_id;
  };
  function offer(discipline_id, department_id, course) {
    db.elective_offerings.push({
      ...db.elective_offerings[0],
      offering_id: db.elective_offerings.length + 1,
      discipline_id,
      department_ids: [department_id],
      courses: [course],
    });
  }
  offer(addDiscipline(1, "Архітектура програмних систем", 8, true), 1, 4);
  for (const [i, [faculty, department, prefix, specialty, first, second, elective]] of programs.entries()) {
    if (!db.faculties.some((f) => f.name === faculty)) db.faculties.push({ faculty_id: db.faculties.length + 1, name: faculty });
    const department_id = db.departments.length + 1;
    db.departments.push({ department_id, faculty, name: "Кафедра " + department.toLowerCase() });
    if (!db.users.some((u) => u.faculty === faculty && u.role === "dean")) addUser("dean", "Деканат · " + faculty, faculty);
    const course = (i % 3) + 1;
    const subjects = [first, second].map((name, j) => ({
      discipline_id: addDiscipline(department_id, name, course * 2 - 1),
      teacher: addUser("teacher", surnames[2 * i + j] + " " + names[(2 * i + j + 6) % names.length], faculty),
    }));
    offer(addDiscipline(department_id, elective, course * 2, true), department_id, course);
    const group_ids = [];
    for (const section of [1, 2]) {
      const group_id = db.groups.length + 1;
      const name = prefix + "-" + course + section;
      group_ids.push(group_id);
      db.groups.push({
        group_id,
        name,
        admission_year: 2027 - course,
        course,
        program_years: 4,
        faculty,
        department_id,
        specialty,
        status: "active",
      });
      const curator = subjects[section - 1].teacher;
      curator.roles.push("curator");
      curator.curated_group_ids.push(group_id);
      const roster_student_ids = surnames
        .slice(0, 10)
        .map((surname, k) => addUser("student", surname + " " + names[(k + group_id) % names.length], faculty, group_id).user_id);
      for (const { discipline_id, teacher } of subjects) {
        const assignment_id = db.teaching_assignments.length + 1;
        db.teaching_assignments.push({
          assignment_id,
          teacher_id: teacher.user_id,
          discipline_id,
          group_id,
          stream_id: null,
          semester_id: 1,
          course_at_assignment: course,
          roster_group_ids: [group_id],
          roster_group_names: { [group_id]: name },
          target_name_at_assignment: name,
          roster_student_ids,
          student_group_ids: Object.fromEntries(roster_student_ids.map((id) => [id, group_id])),
        });
        for (const [j, lesson] of db.lessons.slice(0, 3).entries()) {
          const lesson_id = db.lessons.length + 1;
          db.lessons.push({ ...lesson, lesson_id, assignment_id, group_id });
          for (const student_id of roster_student_ids) {
            const absent = (student_id + lesson_id) % 13 === 0;
            db.attendance.push({
              attendance_id: db.attendance.length + 1,
              student_id,
              lesson_id,
              status: absent ? "absent" : "present",
              reason: absent ? "поважна" : null,
            });
            if (absent) continue;
            const at = lesson.lesson_date + "T10:00:00Z";
            db.grades.push({
              grade_id: db.grades.length + 1,
              student_id,
              lesson_id,
              value: 45 + ((student_id * 7 + discipline_id * 3 + j * 5) % 56),
              recorded_by: teacher.user_id,
              given_at: at,
              updated_at: at,
            });
          }
        }
      }
    }
    db.streams.push({ stream_id: db.streams.length + 1, name: "Потік " + prefix + "-" + course, group_ids, status: "active" });
  }
  for (const a of db.teaching_assignments) {
    if (db.weight_schemes.some((s) => s.discipline_id === a.discipline_id)) continue;
    const weights = Object.fromEntries(lessonTypes.map((type) => [type, 0]));
    weights["Лабораторна робота"] = a.teacher_id === 7 ? 40 : 60;
    weights["Контрольна / розрахунково-графічна робота"] = a.teacher_id === 7 ? 30 : 40;
    weights["Екзамен"] = a.teacher_id === 7 ? 30 : 0;
    db.weight_schemes.push({
      scheme_id: db.weight_schemes.length + 1,
      discipline_id: a.discipline_id,
      course: a.course_at_assignment,
      semester_id: 1,
      method: "weighted",
      weights,
      updated_by: a.teacher_id,
      updated_at: "2026-09-01T09:00:00Z",
    });
  }
  for (const student_id of [1, 2, 4])
    for (const offering_id of [1, 2]) {
      db.elective_enrollments.push({
        enrollment_id: db.elective_enrollments.length + 1,
        student_id,
        discipline_id: offering_id + 4,
        semester_id: 2,
        offering_id,
        catalog: 3 - offering_id,
        status: student_id === 4 ? "approved" : "pending",
        enrolled_at: "2026-10-29T10:00:00Z",
      });
    }
  return db;
}
