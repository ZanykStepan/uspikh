import { Router } from "express";
import { fail } from "../utils/httpError.js";
import { sessionChannel, signalSessionChange, universitySessionChannel } from "../services/notificationBus.js";
import * as developer from "../services/developerService.js";

const userPool = (req) => req.app.locals.deps.pool;
const idOf = (value) => {
  if (!/^\d{1,9}$/.test(value)) fail(400, "Некоректний ідентифікатор.");
  return Number(value);
};

// Зміна виконується в одній транзакції разом із записом у журнал розробника.
async function change(req, action, target, work, detail) {
  const client = await userPool(req).connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [8_100_001]);
    const result = await work(client);
    await developer.recordAction(client, req.developer.developer_id, action, target, detail ?? null, req.ip);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export function createDeveloperRouter({ loginLimiter }) {
  const router = Router();
  router.post("/login", loginLimiter, async (req, res) => res.json(await developer.login(userPool(req), req.body ?? {}, req)));

  router.use(async (req, _res, next) => {
    const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(String(req.headers.authorization || ""))?.[1];
    req.developer = token ? await developer.authenticateDeveloper(userPool(req), token) : null;
    if (!req.developer) return next(Object.assign(new Error("Потрібен вхід розробника."), { status: 401 }));
    next();
  });
  router.post("/logout", async (req, res) => {
    await developer.logout(userPool(req), req.developer);
    res.json({ message: "Вихід виконано." });
  });
  router.get("/overview", async (req, res) => res.json(await developer.overview(userPool(req), req.app.locals.deps.bus)));
  router.get("/audit", async (req, res) => res.json(await developer.ownAudit(userPool(req))));
  router.get("/universities/:universityId", async (req, res) => {
    const universityId = idOf(req.params.universityId);
    await developer.recordAction(userPool(req), req.developer.developer_id, "university.view", `university:${universityId}`, null, req.ip);
    res.json(await developer.universityData(userPool(req), universityId));
  });
  router.post("/universities", async (req, res) =>
    res
      .status(201)
      .json(await change(req, "university.create", null, (db) => developer.createUniversity(db, req.body ?? {}), req.body?.name)),
  );
  router.patch("/universities/:universityId", async (req, res) => {
    const universityId = idOf(req.params.universityId);
    const result = await change(
      req,
      "university.update",
      `university:${universityId}`,
      (db) => developer.updateUniversity(db, universityId, req.body ?? {}),
      JSON.stringify(req.body ?? {}).slice(0, 500),
    );
    if (result.status === "inactive") signalSessionChange(req.app.locals.deps.bus, universitySessionChannel(universityId));
    res.json(result);
  });
  router.post("/universities/:universityId/admins", async (req, res) => {
    const universityId = idOf(req.params.universityId);
    const result = await change(req, "admin.grant", `university:${universityId}`,
      (db) => developer.createAdmin(db, universityId, req.body ?? {}), String(req.body?.email || ""));
    signalSessionChange(req.app.locals.deps.bus, sessionChannel(result.user_id));
    res.status(201).json(result);
  });
  const userAction = (path, action, work, sessionsChanged = false) =>
    router.post(`/users/:userId/${path}`, async (req, res) => {
      const userId = idOf(req.params.userId);
      const result = await change(req, action, `user:${userId}`, (db) => work(db, userId));
      if (sessionsChanged) signalSessionChange(req.app.locals.deps.bus, sessionChannel(userId));
      res.json(result);
    });
  userAction("grant-admin", "admin.grant", (db, id) => developer.setAdmin(db, id, true));
  userAction("revoke-admin", "admin.revoke", (db, id) => developer.setAdmin(db, id, false), true);
  userAction("unlock", "user.unlock", developer.unlock);
  userAction("revoke-sessions", "user.sessions.revoke", developer.revokeSessions, true);
  userAction("reserve-password", "user.reserve_password", developer.reservePassword, true);
  router.use((_req, _res, next) => next(Object.assign(new Error("Маршрут не знайдено."), { status: 404 })));
  return router;
}
