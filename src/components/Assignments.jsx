import { useState } from "react";
import Modal from "./Modal";

// Закріплення обов’язкової дисципліни: нове на семестр, заміна викладача, видалення порожнього.
export default function Assignments({ db, discipline, busy, serverError, onClose, onAction }) {
  const rows = db.teaching_assignments
    .filter((item) => item.discipline_id === discipline.discipline_id)
    .sort((a, b) => b.semester_id - a.semester_id);
  const teachers = db.users.filter((user) => user.roles?.includes("teacher") && user.status === "active");
  const targets = [
    ...db.groups
      .filter((group) => group.status === "active" && group.course * 2 - discipline.semester_number >= 0 && group.course * 2 - discipline.semester_number <= 1)
      .map((group) => ({ key: `group:${group.group_id}`, type: "group", group, label: `Група ${group.name}` })),
    ...db.streams
      .filter((stream) => stream.status === "active")
      .map((stream) => ({
        key: `stream:${stream.stream_id}`,
        type: "stream",
        stream,
        group: db.groups.find((group) => group.group_id === stream.group_ids[0]),
        label: stream.name,
      }))
      .filter(({ group }) => group && [0, 1].includes(group.course * 2 - discipline.semester_number)),
  ];
  const [targetKey, setTargetKey] = useState(targets[0]?.key || "");
  const [teacherId, setTeacherId] = useState(teachers[0]?.user_id || "");
  const target = targets.find((item) => item.key === targetKey) || targets[0];
  // Семестр визначається курсом групи та номером семестру дисципліни.
  const semester =
    target &&
    db.semesters.find(
      (item) =>
        Number(item.academic_year.slice(0, 4)) === target.group.admission_year + target.group.course - 1 &&
        item.term_number === (discipline.semester_number % 2 === 1 ? 1 : 2) &&
        target.group.course * 2 - (item.term_number === 1 ? 1 : 0) === discipline.semester_number,
    );
  const name = (id) => db.users.find((user) => user.user_id === id)?.full_name || "Викладач";
  const termLabel = (id) => {
    const term = db.semesters.find((item) => item.semester_id === id);
    return term ? `${term.term_number} семестр · ${term.academic_year}` : "Семестр";
  };
  return (
    <Modal title={`Призначення: ${discipline.name}`} onClose={onClose} busy={busy}>
      {serverError && (
        <p className="error" role="alert">
          {serverError}
        </p>
      )}
      {rows.map((row) => {
        const finished = db.semesters.find((item) => item.semester_id === row.semester_id)?.end_date < db.today;
        return (
          <fieldset className="assignment-fieldset" key={row.assignment_id}>
            <legend>
              {row.target_name_at_assignment} · {termLabel(row.semester_id)}
            </legend>
            {finished ? (
              <p className="muted">{name(row.teacher_id)} · семестр завершено</p>
            ) : (
              <>
                <label>
                  Викладач
                  <select
                    value={row.teacher_id}
                    disabled={busy}
                    onChange={(event) =>
                      onAction(`/assignments/${row.assignment_id}`, "PATCH", { teacher_id: Number(event.target.value) }, "Викладача змінено.")
                    }
                  >
                    {!teachers.some((user) => user.user_id === row.teacher_id) && <option value={row.teacher_id}>{name(row.teacher_id)}</option>}
                    {teachers.map((user) => (
                      <option key={user.user_id} value={user.user_id}>
                        {user.full_name}
                      </option>
                    ))}
                  </select>
                </label>
                {!db.lessons.some((lesson) => lesson.assignment_id === row.assignment_id) && (
                  <button
                    type="button"
                    className="danger outline"
                    disabled={busy}
                    onClick={() =>
                      window.confirm("Видалити призначення? У журналі ще немає занять.") &&
                      onAction(`/assignments/${row.assignment_id}`, "DELETE", undefined, "Призначення видалено.")
                    }
                  >
                    Видалити призначення
                  </button>
                )}
              </>
            )}
          </fieldset>
        );
      })}
      {!rows.length && <p className="muted">Дисципліна ще ні за ким не закріплена.</p>}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          await onAction(
            "/assignments",
            "POST",
            {
              discipline_id: discipline.discipline_id,
              teacher_id: Number(teacherId),
              semester_id: semester.semester_id,
              target_type: target.type,
              group_id: target.type === "group" ? target.group.group_id : undefined,
              stream_id: target.type === "stream" ? target.stream.stream_id : undefined,
            },
            "Призначення створено.",
          );
        }}
      >
        <fieldset className="assignment-fieldset">
          <legend>Нове призначення</legend>
          <label>
            Група або потік
            <select value={target?.key || ""} onChange={(event) => setTargetKey(event.target.value)}>
              {targets.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.label} · {item.group.course} курс
                </option>
              ))}
            </select>
          </label>
          <label>
            Викладач
            <select value={teacherId} onChange={(event) => setTeacherId(Number(event.target.value))}>
              {teachers.map((user) => (
                <option key={user.user_id} value={user.user_id}>
                  {user.full_name}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            {!target
              ? "Немає груп того курсу, якому відповідає номер семестру дисципліни."
              : semester
                ? `Семестр: ${termLabel(semester.semester_id)}.`
                : "Для цього року вступу ще немає потрібного семестру."}
          </p>
          <button className="primary" disabled={busy || !target || !semester || !teacherId || semester.end_date < db.today}>
            Закріпити
          </button>
        </fieldset>
      </form>
    </Modal>
  );
}
