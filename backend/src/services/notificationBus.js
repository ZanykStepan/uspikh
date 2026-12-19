import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { createClient } from "redis";

const channel = (userId) => `notifications:${userId}`;
export const sessionChannel = (userId) => `sessions:${userId}`;
export const universitySessionChannel = (universityId) => `universities:${universityId}:sessions`;

export function signalSessionChange(bus, topic) {
  void bus.publish(topic, {}).catch(console.error);
}

export function createMemoryBus() {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  return {
    kind: "memory",
    async publish(userId, notification) {
      emitter.emit(channel(userId), notification);
    },
    async subscribe(userId, handler) {
      emitter.on(channel(userId), handler);
      return () => emitter.off(channel(userId), handler);
    },
    async close() {},
  };
}

async function within(promise, ms = 300) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Redis не відповідає")), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function createRedisBus(url, log = console) {
  const socket = { reconnectStrategy: (retries) => Math.min(retries * 200, 2000) };
  // Без черги офлайн-команд: коли Redis недоступний, команда одразу повертає помилку, а не чекає.
  const publisher = createClient({ url, socket, disableOfflineQueue: true });
  const subscriber = createClient({ url, socket });
  for (const client of [publisher, subscriber]) client.on("error", (error) => log.warn?.(`Redis: ${error.message}`));
  const listeners = new Map();
  const processChannel = randomUUID();
  const deliver = (name, payload) => {
    for (const handler of listeners.get(name) || []) handler(payload);
  };
  try {
    await within(Promise.all([publisher.connect(), subscriber.connect()]), 2500);
    await within(subscriber.pSubscribe("notifications:*", (message, name) => {
      try {
        const entry = JSON.parse(message);
        if (entry.origin !== processChannel) deliver(name, entry.origin ? entry.payload : entry);
      } catch (error) {
        log.warn?.(`Redis: ${error.message}`);
      }
    }), 2500);
  } catch (error) {
    for (const client of [publisher, subscriber]) if (client.isOpen) client.destroy();
    throw error;
  }
  return {
    kind: "redis",
    async publish(userId, notification) {
      const name = channel(userId);
      deliver(name, notification);
      if (!publisher.isReady) return;
      try {
        await within(publisher.publish(name, JSON.stringify({ origin: processChannel, payload: notification })));
      } catch (error) {
        log.warn?.(`Redis: ${error.message}`);
      }
    },
    async subscribe(userId, handler) {
      const name = channel(userId);
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(handler);
      return () => {
        listeners.get(name)?.delete(handler);
        if (!listeners.get(name)?.size) listeners.delete(name);
      };
    },
    async close() {
      for (const client of [subscriber, publisher]) if (client.isOpen) client.destroy();
    },
  };
}

export async function createBus(url, log = console) {
  if (!url) return createMemoryBus();
  try {
    return await createRedisBus(url, log);
  } catch (error) {
    log.warn?.(`Redis недоступний (${error.message}); сповіщення працюватимуть без Redis у межах одного процесу.`);
    return createMemoryBus();
  }
}
