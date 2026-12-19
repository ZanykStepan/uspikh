import { useCallback, useEffect, useState } from "react";
import { request } from "../api";
import { formatDateTime } from "../format";
import { Badge, Empty, Head } from "./ui";

export const loginReasons = {
  bad_password: "Неправильний пароль",
  locked: "Обліковий запис заблоковано",
  unknown_user: "Невідомий користувач",
  temporary_expired: "Тимчасовий пароль прострочено",
  not_registered: "Не зареєстрований",
  domain_denied: "Сторонній домен",
  sub_mismatch: "Інший акаунт Google",
};

// Журнал входів університету та зняття блокувань.
export default function Security({ busy, onAction }) {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [failedOnly, setFailedOnly] = useState(false);
  const load = useCallback(() => {
    request("/admin/login-events?limit=500").then(setEvents, (failure) => setError(failure.message));
  }, []);
  useEffect(load, [load]);
  const query = search.trim().toLocaleLowerCase("uk");
  const rows = (events || []).filter(
    (item) => (!failedOnly || !item.success) && (!query || `${item.full_name} ${item.email} ${item.ip}`.toLocaleLowerCase("uk").includes(query)),
  );
  const locked = [...new Map((events || []).filter((item) => item.locked).map((item) => [item.user_id, item])).values()];
  return (
    <>
      <Head eyebrow="БЕЗПЕКА" title="Входи в систему" lead="Останні 500 спроб входу користувачів вашого університету." action={<button onClick={load}>Оновити</button>} />
      {error && <div className="error-banner" role="alert">{error}</div>}
      {locked.length > 0 && (
        <section className="panel">
          <div className="panel-head"><h2>Заблоковані облікові записи</h2></div>
          {locked.map((item) => (
            <div className="notification-row" key={item.user_id}>
              <div><strong>{item.full_name}</strong><small>{item.email}</small></div>
              <button disabled={busy} onClick={async () => (await onAction(`/admin/users/${item.user_id}/unlock`, "POST", undefined, "Блокування знято.")) && load()}>Розблокувати</button>
            </div>
          ))}
        </section>
      )}
      <div className="toolbar">
        <label className="field-inline">Пошук<input type="search" aria-label="Пошук у журналі входів" placeholder="ПІБ, пошта або адреса" value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label className="field-inline">Показати<select value={failedOnly ? "failed" : "all"} onChange={(event) => setFailedOnly(event.target.value === "failed")}><option value="all">Усі спроби</option><option value="failed">Лише невдалі</option></select></label>
      </div>
      <section className="panel">
        <div className="table-wrap">
          <table className="mobile-stack-table">
            <thead><tr><th>Час</th><th>Користувач</th><th>Спосіб</th><th>Результат</th><th>Адреса</th></tr></thead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.event_id}>
                  <td data-label="Час">{formatDateTime(item.at)}</td>
                  <td data-label="Користувач"><strong>{item.full_name}</strong><br />{item.email}</td>
                  <td data-label="Спосіб">{item.method === "google" ? "Google" : "Пароль"}</td>
                  <td data-label="Результат"><Badge value={item.success ? "approved" : "rejected"} label={item.success ? "Успішно" : loginReasons[item.reason] || "Відмова"} /></td>
                  <td data-label="Адреса">{item.ip || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {events && !rows.length && <Empty title="Подій немає" />}
        {!events && !error && <p className="muted">Завантаження…</p>}
      </section>
    </>
  );
}
