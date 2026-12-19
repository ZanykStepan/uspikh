import { useState } from "react";
import { Plus, Pencil, Trash2 } from "lucide-react";
import Modal from "./Modal";
import { Actions, Head } from "./ui";

function Editor({ db, kind, record, busy, serverError, onClose, onAction }) {
  const isDepartment = kind === "departments";
  const [name, setName] = useState(record?.name || "");
  const [faculty, setFaculty] = useState(record?.faculty || (db.me.role === "dean" ? db.me.faculty : db.faculties[0]?.name || ""));
  const noun = isDepartment ? "кафедру" : "факультет";
  return (
    <Modal title={`${record ? "Редагувати" : "Додати"} ${noun}`} onClose={onClose} busy={busy}>
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const id = record?.[isDepartment ? "department_id" : "faculty_id"];
          const ok = await onAction(`/${kind}${id ? `/${id}` : ""}`, id ? "PATCH" : "POST", isDepartment ? { name, faculty } : { name }, "Структуру оновлено.");
          if (ok) onClose();
        }}
      >
        <label>
          Назва
          <input autoFocus required minLength={3} maxLength={200} value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        {isDepartment && (
          <label>
            Факультет
            <select value={faculty} disabled={db.me.role === "dean"} onChange={(event) => setFaculty(event.target.value)}>
              {db.faculties.map((item) => <option key={item.faculty_id} value={item.name}>{item.name}</option>)}
            </select>
          </label>
        )}
        <Actions busy={busy} onClose={onClose} error={serverError} />
      </form>
    </Modal>
  );
}

// Факультети й кафедри університету.
export default function Structure({ db, busy, serverError, onAction, onOpen }) {
  const [editing, setEditing] = useState(null);
  const [search, setSearch] = useState("");
  const admin = db.me.role === "admin";
  const query = search.trim().toLocaleLowerCase("uk");
  const faculties = db.faculties
    .filter((item) => admin || item.name === db.me.faculty)
    .filter((item) => !query || `${item.name} ${db.departments.filter((d) => d.faculty === item.name).map((d) => d.name).join(" ")}`.toLocaleLowerCase("uk").includes(query))
    .sort((a, b) => a.name.localeCompare(b.name, "uk"));
  const open = (value) => {
    onOpen();
    setEditing(value);
  };
  const remove = (kind, id, name) =>
    window.confirm(`Видалити «${name}»?`) && onAction(`/${kind}/${id}`, "DELETE", undefined, "Запис видалено.");
  return (
    <>
      <Head
        eyebrow={db.university.name.toUpperCase()}
        title="Структура"
        lead="Факультети та кафедри. Кафедра групи визначає каталоги вибіркових дисциплін для її студентів."
        action={
          <div className="row-actions">
            {admin && (
              <button onClick={() => open({ kind: "faculties" })}>
                <Plus size={16} /> Факультет
              </button>
            )}
            <button className="primary" disabled={!db.faculties.length} onClick={() => open({ kind: "departments" })}>
              <Plus size={16} /> Кафедра
            </button>
          </div>
        }
      />
      <div className="toolbar">
        <label className="field-inline">
          Пошук
          <input type="search" aria-label="Пошук у структурі" placeholder="Факультет або кафедра" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
      </div>
      <section className="panel record-list">
        {faculties.map((faculty) => {
          const departments = db.departments.filter((item) => item.faculty === faculty.name).sort((a, b) => a.name.localeCompare(b.name, "uk"));
          return (
            <details className="record-accordion" key={faculty.faculty_id} open={!admin || departments.length > 0}>
              <summary>
                <strong>{faculty.name}</strong>
                <span>Кафедр: {departments.length}</span>
              </summary>
              <div className="record-body">
                {departments.map((department) => (
                  <div className="structure-row" key={department.department_id}>
                    <div>
                      <strong>{department.name}</strong>
                      <small className="muted">Груп: {db.groups.filter((group) => group.department_id === department.department_id).length}</small>
                    </div>
                    <div className="row-actions">
                      <button onClick={() => open({ kind: "departments", record: department })}>
                        <Pencil size={15} /> Редагувати
                      </button>
                      {admin && (
                        <button className="danger outline" disabled={busy} onClick={() => remove("departments", department.department_id, department.name)}>
                          <Trash2 size={15} /> Видалити
                        </button>
                      )}
                    </div>
                  </div>
                ))}
                {!departments.length && <p className="muted">Кафедр ще немає.</p>}
                {admin && (
                  <div className="row-actions">
                    <button onClick={() => open({ kind: "faculties", record: faculty })}>Перейменувати факультет</button>
                    <button className="danger outline" disabled={busy} onClick={() => remove("faculties", faculty.faculty_id, faculty.name)}>Видалити факультет</button>
                  </div>
                )}
              </div>
            </details>
          );
        })}
        {!faculties.length && <p className="muted">Факультетів за пошуком немає.</p>}
      </section>
      {editing && <Editor db={db} kind={editing.kind} record={editing.record} busy={busy} serverError={serverError} onClose={() => setEditing(null)} onAction={onAction} />}
    </>
  );
}
