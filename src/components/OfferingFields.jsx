import { enrollmentDeadline, nextTeachingSemester } from "../../shared/academic.mjs";
import { Checks } from "./ui";

export const offeringDefaults = (db) => {
  const today = db.today;
  const target = nextTeachingSemester(db.semesters, today);
  const deadline = new Date(Date.parse(today) + 30 * 86400000).toISOString().slice(0, 10);
  return {
    semester_id: target?.semester_id || "",
    department_ids: [],
    courses: [],
    enrollment_start: today,
    enrollment_deadline: target && deadline > enrollmentDeadline(target) ? enrollmentDeadline(target) : deadline,
  };
};

// Кому, на який семестр і в який період пропонується вибіркова дисципліна.
export default function OfferingFields({ db, value, onChange, lockSemester = false }) {
  const set = (key, next) => onChange({ ...value, [key]: next });
  const semester = lockSemester
    ? db.semesters.find((item) => item.semester_id === value.semester_id)
    : nextTeachingSemester(db.semesters, db.today);
  const latest = semester && enrollmentDeadline(semester);
  const maxDeadline = lockSemester && value.enrollment_deadline > latest
    ? value.enrollment_deadline
    : latest;
  return (
    <>
      <label>
        Семестр викладання
        <input readOnly value={semester ? `${semester.term_number} семестр · ${semester.academic_year}` : "Наступний семестр ще не створено"} />
      </label>
      <label>
        Початок запису
        <input type="date" required max={maxDeadline} value={value.enrollment_start} onChange={(event) => set("enrollment_start", event.target.value)} />
      </label>
      <label>
        Завершення запису
        <input type="date" required min={value.enrollment_start} max={maxDeadline} value={value.enrollment_deadline} onChange={(event) => set("enrollment_deadline", event.target.value)} />
      </label>
      <Checks
        legend="Кафедри, яким пропонується"
        options={db.departments.map((item) => [item.department_id, `${item.name} · ${item.faculty}`])}
        value={value.department_ids}
        onChange={(next) => set("department_ids", next)}
      />
      <Checks
        legend="Курси під час викладання"
        options={[1, 2, 3, 4, 5, 6].map((course) => [course, `${course} курс`])}
        value={value.courses}
        onChange={(next) => set("courses", next)}
      />
    </>
  );
}
