import { BookOpen } from "lucide-react";

export const statusNames = {
  pending: "Очікує",
  approved: "Підтверджено",
  rejected: "Відхилено",
  open: "Відкрита",
  closed: "Закрита",
  cancelled: "Скасована",
  active: "Активний",
  inactive: "Неактивний",
  graduated: "Випускник",
};

export function Badge({ value, label }) {
  return <span className={`badge status-${value}`}>{label || statusNames[value] || value}</span>;
}

export function Empty({ title = "Поки немає записів", text = "Змініть пошук або фільтр." }) {
  return (
    <div className="empty">
      <BookOpen />
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  );
}

export function Head({ eyebrow, title, lead, action }) {
  return (
    <div className="page-heading">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {lead && <p className="muted">{lead}</p>}
      </div>
      {action}
    </div>
  );
}

export function Checks({ legend, options, value, onChange }) {
  const toggle = (id, checked) => onChange(checked ? [...new Set([...value, id])] : value.filter((item) => item !== id));
  return (
    <fieldset className="checkbox-fieldset">
      <legend>{legend}</legend>
      {options.map(([id, label]) => (
        <label className="check-choice" key={id}>
          <input type="checkbox" checked={value.includes(id)} onChange={(event) => toggle(id, event.target.checked)} />
          {label}
        </label>
      ))}
      {!options.length && <p className="muted">Немає доступних варіантів.</p>}
    </fieldset>
  );
}

export function Actions({ busy, onClose, submit = "Зберегти", error }) {
  return (
    <>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="modal-actions">
        <button type="button" onClick={onClose}>
          Скасувати
        </button>
        <button className="primary" disabled={busy}>
          {busy ? "Збереження…" : submit}
        </button>
      </div>
    </>
  );
}
