import { authenticateToken } from "../services/authService.js";

// З тимчасовим паролем доступні лише ці адреси.
const PASSWORD_ONLY = new Set(["/auth/security", "/auth/password", "/auth/logout"]);

export async function authenticate(req, _res, next) {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(String(req.headers.authorization || ""))?.[1];
  const { pool } = req.app.locals.deps;
  req.auth = token ? await authenticateToken(pool, token) : null;
  req.token = token || null;
  if (req.auth?.mustChangePassword && !PASSWORD_ONLY.has(req.path))
    return next(Object.assign(new Error("Спершу змініть тимчасовий пароль."), { status: 403 }));
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.auth && !req.app.locals.deps.allowDemoHeader) return next(Object.assign(new Error("Профіль недоступний."), { status: 401 }));
  next();
}
