import type { StorageArea } from "./shortcut-store";
import { TAB_GROUP_COLORS, type TabGroupColor, type TabGroupViewModel } from "./tab-group-model";
import type { TabViewModel } from "./tab-model";

const storageKey = "closedTabGroups";

type ClosedTabGroup = {
  id: string;
  title: string;
  color: TabGroupColor;
  urls: string[];
};

function isReopenableUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return ["https:", "http:", "file:"].includes(url.protocol)
      || url.href === "chrome://newtab/" || url.href === "about:blank";
  } catch {
    return false;
  }
}

function isClosedTabGroup(value: unknown): value is ClosedTabGroup {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ClosedTabGroup>;
  return typeof entry.id === "string" && typeof entry.title === "string"
    && entry.color !== undefined && TAB_GROUP_COLORS.includes(entry.color)
    && Array.isArray(entry.urls) && entry.urls.length > 0 && entry.urls.every(isReopenableUrl);
}

export function createClosedTabGroups(
  elements: { document: Document; after: HTMLElement },
  deps: {
    storage: StorageArea;
    tabs: Pick<typeof chrome.tabs, "create" | "group" | "query" | "remove" | "ungroup">;
    tabGroups: Pick<typeof chrome.tabGroups, "update">;
    getWindowId(): number | undefined;
    runOperation(operation: Promise<void>): void;
  },
) {
  const { document, after } = elements;
  const viewport = document.defaultView!;
  const panel = document.createElement("details");
  panel.id = "closed-tab-groups";
  panel.hidden = true;
  const label = document.createElement("summary");
  label.textContent = "已关闭标签组";
  const list = document.createElement("ul");
  panel.append(label, list);
  after.after(panel);

  let active = true;
  let pending = false;
  const withLock = async (operation: () => Promise<void>): Promise<void> => {
    const locks = viewport.navigator.locks;
    if (locks) {
      await locks.request(storageKey, operation);
    } else {
      await operation();
    }
  };

  /** 读取当前浏览器配置文件保存的分组。 */
  async function load(): Promise<ClosedTabGroup[]> {
    const value = (await deps.storage.get(storageKey))[storageKey];
    return Array.isArray(value) ? value.filter(isClosedTabGroup) : [];
  }

  function render(entries: ClosedTabGroup[]): void {
    if (!active) return;
    panel.hidden = entries.length === 0;
    list.replaceChildren();
    for (const entry of entries) {
      const item = document.createElement("li");
      const title = document.createElement("span");
      title.textContent = entry.title || "未命名分组";
      const reopen = document.createElement("button");
      reopen.type = "button";
      reopen.textContent = "重新打开";
      reopen.addEventListener("click", () => runEntryOperation(entry.id, "reopen"));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "删除标签组";
      remove.addEventListener("click", () => {
        if (viewport.confirm("确定删除这个已关闭的标签组？")) runEntryOperation(entry.id, "delete");
      });
      item.append(title, reopen, remove);
      list.append(item);
    }
  }

  /**
   * 对保存的分组执行手动恢复或删除，恢复失败时清理本次创建的页面。
   *
   * Args:
   *   id: 保存记录 ID。
   *   action: 要执行的操作。
   * Returns:
   *   无。
   * Raises:
   *   无，异步错误交由侧边栏显示。
   */
  function runEntryOperation(id: string, action: "reopen" | "delete"): void {
    if (pending) return;
    const windowId = deps.getWindowId();
    if (action === "reopen" && windowId === undefined) return;
    pending = true;
    deps.runOperation(withLock(async () => {
      const entries = await load();
      const entry = entries.find((candidate) => candidate.id === id);
      if (!entry) {
        render(entries);
        return;
      }
      const remaining = entries.filter((candidate) => candidate.id !== id);
      const created: number[] = [];
      let grouped = false;
      try {
        if (action === "reopen") {
          for (const url of entry.urls) {
            const tab = await deps.tabs.create({ windowId, url, active: false });
            if (tab.id === undefined) throw new Error("新标签页缺少 ID");
            created.push(tab.id);
          }
          const groupId = await deps.tabs.group({
            tabIds: created as [number, ...number[]],
            createProperties: { windowId },
          });
          grouped = true;
          const group = await deps.tabGroups.update(groupId, { title: entry.title, color: entry.color });
          if (!group) throw new Error("标签组已不存在");
        }
        await deps.storage.set({ [storageKey]: remaining });
      } catch (cause) {
        if (grouped) await deps.tabs.ungroup(created as [number, ...number[]]).catch(() => undefined);
        if (created.length > 0) await deps.tabs.remove(created).catch(() => undefined);
        const message = action === "reopen" ? "无法重新打开标签组" : "无法删除已关闭的标签组";
        throw new Error(message, { cause });
      }
      render(remaining);
    }).finally(() => { pending = false; }));
  }

  const refresh = (): void => {
    if (deps.getWindowId() === undefined) return;
    void withLock(async () => render(await load())).catch(() => undefined);
  };
  let initialRefresh: number | undefined;
  viewport.addEventListener("focus", refresh);

  return {
    loadAfterFirstRender(): void {
      initialRefresh = viewport.setTimeout(refresh, 0);
    },
    /**
     * 保存名称、颜色和有序网址后再关闭组内页面。
     *
     * Args:
     *   group: 要关闭的标签组。
     *   members: 按标签顺序排列的成员。
     *   close: 执行组内页面关闭的操作。
     * Returns:
     *   操作完成后兑现的 Promise。
     * Raises:
     *   Error: 网址无法恢复，或保存和关闭失败。
     */
    async close(group: TabGroupViewModel, members: readonly TabViewModel[], close: () => Promise<void>): Promise<void> {
      if (deps.getWindowId() === undefined) throw new Error("此窗口无法保存标签组");
      const urls = members.map((tab) => tab.url);
      if (!urls.every(isReopenableUrl)) throw new Error("标签组包含无法重新打开的页面");
      const entry: ClosedTabGroup = {
        id: viewport.crypto.randomUUID(),
        title: group.title,
        color: group.color,
        urls,
      };
      await withLock(async () => {
        const previous = await load();
        let entries = [entry, ...previous];
        await deps.storage.set({ [storageKey]: entries }).catch((cause: unknown) => {
          throw new Error("无法保存标签组，组内页面仍保留", { cause });
        });
        try {
          await close();
        } catch (error) {
          // Chrome 可能只关闭了部分页面。保留已关闭页面的恢复记录。
          try {
            const openTabs = await deps.tabs.query({ windowId: group.windowId });
            const openIds = new Set(openTabs.map((tab) => tab.id));
            const closedUrls = members.filter((tab) => !openIds.has(tab.id)).map((tab) => tab.url);
            const recovered = closedUrls.length > 0 ? [{ ...entry, urls: closedUrls }, ...previous] : previous;
            await deps.storage.set({ [storageKey]: recovered });
            entries = recovered;
          } catch {
            // 无法核对状态时保留完整记录，以便手动恢复。
          }
          throw error;
        } finally {
          render(entries);
        }
      });
    },
    destroy(): void {
      active = false;
      viewport.clearTimeout(initialRefresh);
      viewport.removeEventListener("focus", refresh);
      panel.remove();
    },
  };
}
