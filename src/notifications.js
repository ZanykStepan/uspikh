import { UNAUTHORIZED } from "./api";

export function listenNotifications(onNotification) {
  let stopped = false;
  let controller = null;

  async function connect() {
    const token = sessionStorage.getItem("uspikh-token");
    if (!token) return;
    const doneWithSession = () => {
      stopped = true;
      if (sessionStorage.getItem("uspikh-token") === token)
        window.dispatchEvent(new CustomEvent(UNAUTHORIZED, { detail: { tokenKey: "uspikh-token" } }));
    };
    controller = new AbortController();
    const response = await fetch("/api/notifications/stream", { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    // Сеанс закрито або доступ обмежено: повторювати запити немає сенсу.
    if (response.status === 401 || response.status === 403) {
      if (response.status === 401) doneWithSession();
      else stopped = true;
      return;
    }
    if (!response.ok || !response.body) throw new Error("stream");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1];
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (name === "session-ended") {
          doneWithSession();
          await reader.cancel();
          return;
        }
        if (name === "notification" && data) onNotification(JSON.parse(data));
      }
    }
  }

  (async () => {
    while (!stopped) {
      try { await connect(); } catch { /* повторне підключення нижче */ }
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, 3000));
    }
  })();

  return () => {
    stopped = true;
    controller?.abort();
  };
}
