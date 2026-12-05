const eventNames = [
  "onCreated", "onRemoved", "onUpdated", "onActivated", "onMoved",
  "onAttached", "onDetached", "onReplaced",
] as const;

/**
 * 在窗口快照请求前记录标签事件，交给正常订阅者按窗口筛选并按顺序回放。
 *
 * Args:
 *   tabs: Chrome 标签接口。
 * Returns:
 *   暂存订阅接口及回放、清理函数。
 * Raises:
 *   Chrome 拒绝注册事件时抛出原始异常。
 */
export function bufferStartupTabEvents(tabs: typeof chrome.tabs) {
  type Listener = (...args: unknown[]) => void;
  type Event = { addListener(listener: Listener): void; removeListener(listener: Listener): void };
  const queued: Array<{ name: typeof eventNames[number]; args: unknown[] }> = [];
  const listeners = new Map<string, Set<Listener>>();
  const removers: Array<() => void> = [];
  let buffering = true;
  for (const name of eventNames) {
    const event = tabs[name] as unknown as Event;
    const subscribers = new Set<Listener>();
    listeners.set(name, subscribers);
    const listener: Listener = (...args) => {
      if (buffering) queued.push({ name, args });
      else for (const subscriber of subscribers) subscriber(...args);
    };
    event.addListener(listener);
    removers.push(() => event.removeListener(listener));
  }
  const api = new Proxy(tabs, {
    get(target, key, receiver) {
      const subscribers = typeof key === "string" ? listeners.get(key) : undefined;
      if (!subscribers) return Reflect.get(target, key, receiver) as unknown;
      return {
        addListener(listener: Listener) { subscribers.add(listener); },
        removeListener(listener: Listener) { subscribers.delete(listener); },
      };
    },
  });
  return {
    api,
    replay(): void {
      for (let index = 0; index < queued.length; index += 1) {
        const event = queued[index]!;
        for (const listener of listeners.get(event.name)!) listener(...event.args);
      }
      queued.length = 0;
      buffering = false;
    },
    destroy(): void {
      for (const remove of removers) remove();
      for (const subscribers of listeners.values()) subscribers.clear();
      queued.length = 0;
    },
  };
}
