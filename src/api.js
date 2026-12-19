const OFFLINE = "Немає зв’язку із сервером. Перевірте з’єднання та повторіть спробу.";
export const UNAUTHORIZED = "uspikh:unauthorized";

export async function request(path, { method = "GET", body, signal, tokenKey = "uspikh-token" } = {}) {
  const token = sessionStorage.getItem(tokenKey);
  let response;
  try {
    response = await fetch("/api" + path, {
      method,
      signal,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error(OFFLINE);
  }
  if (response.status === 401 && token && sessionStorage.getItem(tokenKey) === token)
    window.dispatchEvent(new CustomEvent(UNAUTHORIZED, { detail: { tokenKey } }));
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error(`Сервер відповів некоректно (код ${response.status}). Спробуйте пізніше.`);
  }
  if (!response.ok) {
    throw Object.assign(new Error(data?.message || "Не вдалося виконати запит."), { status: response.status, data });
  }
  return data;
}
