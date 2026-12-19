import { fail } from "../utils/httpError.js";
import { sessionChannel, universitySessionChannel } from "../services/notificationBus.js";
import { authenticateToken } from "../services/authService.js";

const currentUserId = (req) => {
  const { allowDemoHeader } = req.app.locals.deps;
  return req.auth?.userId ?? (allowDemoHeader ? Number(req.headers["x-demo-user"] || 1) : null);
};

export async function unread(req, res) {
  const { pool, bus } = req.app.locals.deps;
  const userId = currentUserId(req);
  if (!userId) fail(401, "Профіль недоступний.");
  const { rows } = await pool.query("SELECT count(*)::int AS total FROM notifications WHERE user_id = $1 AND NOT is_read", [userId]);
  res.json({ unread: rows[0].total, source: bus.kind });
}

export async function stream(req, res) {
  const { bus, pool } = req.app.locals.deps;
  const userId = currentUserId(req);
  if (!userId) fail(401, "Профіль недоступний.");
  res.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  let closed = false;
  let heartbeat;
  const unsubscribers = [];
  res.once("close", () => {
    closed = true;
    clearInterval(heartbeat);
    for (const unsubscribe of unsubscribers) unsubscribe();
  });
  const stillAllowed = async () => {
    if (closed || res.writableEnded) return false;
    if (!req.token) return true;
    const session = await authenticateToken(pool, req.token).catch(() => null);
    if ((!session || session.mustChangePassword) && !closed && !res.writableEnded) {
      res.write("event: session-ended\ndata: {}\n\n");
      res.end();
    }
    return Boolean(session && !session.mustChangePassword && !closed && !res.writableEnded);
  };
  const subscribe = async (topic, handler) => {
    const unsubscribe = await bus.subscribe(topic, handler);
    if (closed) unsubscribe();
    else unsubscribers.push(unsubscribe);
  };
  res.flushHeaders();
  await subscribe(userId, async (notification) => {
    if (await stillAllowed()) res.write(`event: notification\ndata: ${JSON.stringify(notification)}\n\n`);
  });
  if (req.auth) {
    await subscribe(sessionChannel(userId), stillAllowed);
    await subscribe(universitySessionChannel(req.auth.universityId), stillAllowed);
  }
  if (!(await stillAllowed())) return;
  res.write(`event: ready\ndata: ${JSON.stringify({ source: bus.kind })}\n\n`);
  heartbeat = setInterval(async () => {
    if (await stillAllowed()) res.write(": ping\n\n");
  }, 10000);
}
