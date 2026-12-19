export const lessonTypes = [
  "Лекція", "Практична робота", "Лабораторна робота", "Семінар",
  "Контрольна / розрахунково-графічна робота", "Реферат", "Курсова робота",
  "Курсовий проєкт", "Практика", "Колоквіум", "Контроль самостійної роботи",
  "Екзамен", "Зошит 12", "Напам'ять 12", "Лабораторна 12", "Семінар 12",
  "Практичне зан. 12", "Тематична 12", "Дод. результат 12",
];

export const legacyLessonTypes = {
  "лекція": "Лекція", "практична": "Практична робота",
  "лабораторна": "Лабораторна робота", "модуль": "Контрольна / розрахунково-графічна робота",
  "залік": "Контроль самостійної роботи", "іспит": "Екзамен",
};

export const gradeScales = [5, 10, 12, 20, 100];
export const defaultScale = (type) => type.endsWith(" 12") ? 12 : 100;
export const normalizedGrade = (grade, lesson) => {
  if (!grade || !lesson) return null;
  const maximum = lesson.max_score || 100;
  return Math.round((grade.value / maximum * 100) * 10) / 10;
};

export const faculties = [
  "Фізико-технічний факультет", "Факультет математики та інформатики",
  "Економічний факультет", "Факультет управління",
  "Коломийський навчально-науковий інститут", "Навчально-науковий Інститут мистецтв",
  "Навчально-науковий Юридичний інститут", "Педагогічний факультет",
  "Факультет іноземних мов", "Факультет історії, політології і міжнародних відносин",
  "Факультет природничих наук", "Факультет туризму",
  "Факультет фізичного виховання і спорту", "Факультет філології",
  "Факультет психології", "Загальноуніверситетські кафедри",
  "Івано-Франківський фаховий коледж", "Навчально-науковий інститут військових лідерів",
];

export const semesterNumber = (course, term) => (course - 1) * 2 + term;

export { convertSemesterScore } from "./scales.mjs";

// Найближчий семестр, заняття якого ще не почались.
export function nextTeachingSemester(semesters, today) {
  return semesters
    .filter((semester) => semester.start_date > today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))[0];
}

export function enrollmentDeadline(semester) {
  const start = Date.parse(semester.start_date);
  return new Date(start - 86400000).toISOString().slice(0, 10);
}

export function lessonAppliesToStudent(assignment, lesson, studentId) {
  const groupId = Number(assignment?.student_group_ids?.[studentId]);
  const learningFrom = assignment?.learning_from?.[studentId];
  return (!lesson.group_id || lesson.group_id === groupId) && (!learningFrom || lesson.lesson_date >= learningFrom);
}

export function journalLessons(db, assignment, studentId) {
  const recordedLessons = new Set([
    ...db.grades.filter((grade) => grade.student_id === studentId).map((grade) => grade.lesson_id),
    ...db.attendance.filter((record) => record.student_id === studentId && record.status !== "unmarked").map((record) => record.lesson_id),
  ]);
  return db.lessons.filter((lesson) => lesson.assignment_id === assignment.assignment_id
    && (lessonAppliesToStudent(assignment, lesson, studentId) || recordedLessons.has(lesson.lesson_id)));
}
