import { HttpError } from "../utils/httpError.js";
import { saveDirectoryRecord } from "./directoryService.js";

const MAX_ROWS = 500;

function* records(text, delimiter) {
  let cells = [];
  let cell = "";
  let line = 1;
  let start = 1;
  let quoted = false;
  let closedQuote = false;
  let invalid = false;

  for (let i = 0; i <= text.length; i += 1) {
    const char = text[i];
    if (quoted && char !== undefined) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else {
        cell += char;
        if (char === "\n") line += 1;
      }
      continue;
    }
    if (char === delimiter || char === "\n" || char === undefined) {
      cells.push(cell.trim());
      if (char !== delimiter) {
        if (cells.length > 1 || cells[0] || invalid || quoted) {
          yield { line: start, cells, ...(invalid || quoted ? { error: "Некоректні лапки у CSV." } : {}) };
        }
        line += 1;
        start = line;
        cells = [];
        invalid = false;
      }
      cell = "";
      closedQuote = false;
      continue;
    }
    if (char === '"' && !cell.trim() && !closedQuote) {
      cell = "";
      quoted = true;
    } else {
      if (char === '"' || (closedQuote && char.trim())) invalid = true;
      cell += char;
    }
  }
}

const HEADER = /^(піб|прізвище(?:[ ,]+ім[’']я.*)?|full_?name|name)$/i;

export function parseCsv(text) {
  const content = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const semicolon = records(content, ";");
  const first = semicolon.next().value;
  if (!first) return [];
  const rows = first.cells.length > 1 ? [first, ...semicolon] : [...records(content, ",")];
  if (rows[0] && !rows[0].error && HEADER.test(rows[0].cells[0])) rows.shift();
  return rows;
}

export function importStudents(c) {
  const { db, actor, body, fail } = c;
  if (!["admin", "dean"].includes(actor.role)) fail(403, "Імпорт студентів виконує адміністратор або деканат.");
  if (typeof body.csv !== "string" || !body.csv.trim()) fail(422, "Додайте вміст CSV: рядки «ПІБ; пошта; група».");
  const rows = parseCsv(body.csv);
  if (!rows.length) fail(422, "У файлі немає рядків для імпорту.");
  if (rows.length > MAX_ROWS) fail(422, `За один раз можна імпортувати не більше ${MAX_ROWS} рядків.`);

  const result = [];
  for (const { line, cells, error: parseError } of rows) {
    const [fullName = "", email = "", groupName = ""] = cells;
    const item = { line, full_name: fullName, email: email.toLowerCase(), group: groupName, status: "ok", message: "" };
    try {
      if (parseError) throw new HttpError(422, parseError);
      if (cells.length !== 3) throw new HttpError(422, "Потрібні три значення: ПІБ, пошта, група.");
      const candidates = db.groups.filter(
        (group) =>
          group.status === "active" &&
          group.name.toLowerCase() === groupName.toLowerCase() &&
          (actor.role === "admin" || group.faculty === actor.faculty),
      );
      if (!candidates.length) throw new HttpError(422, `Активної групи «${groupName}» немає.`);
      if (candidates.length > 1) throw new HttpError(422, `Назва групи «${groupName}» неоднозначна: вона є на кількох факультетах.`);
      saveDirectoryRecord({
        ...c,
        req: { method: "POST" },
        resource: "users",
        body: { full_name: fullName, email, roles: ["student"], group_id: candidates[0].group_id, status: "active" },
      });
    } catch (error) {
      if (!error.status) throw error;
      item.status = "error";
      item.message = error.message;
    }
    result.push(item);
  }
  const errors = result.filter((item) => item.status === "error").length;
  const summary = { total: result.length, valid: result.length - errors, errors, rows: result };
  if (body.dry_run || errors) {
    const message = errors ? `Імпорт не виконано: у файлі ${errors} рядків із помилками.` : "Перевірку пройдено. Дані ще не збережено.";
    return {
      status: errors && !body.dry_run ? 422 : 200,
      data: { ...summary, message, dry_run: Boolean(body.dry_run), status: errors && !body.dry_run ? 422 : 200 },
      rollback: true,
    };
  }
  c.audit(actor, "users.import", "users", `Імпортовано студентів: ${result.length}`);
  return { status: 201, data: { ...summary, message: `Імпортовано студентів: ${result.length}.`, dry_run: false } };
}
