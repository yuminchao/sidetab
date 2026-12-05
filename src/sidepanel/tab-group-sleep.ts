import { assertValidTabGroupId } from "./tab-group-actions";

/**
 * 休眠分组内的后台标签，跳过活动标签和已休眠标签。
 *
 * Args:
 *   tabs: 查询和休眠标签所需的 Chrome API。
 *   groupId: 目标分组 ID。
 * Returns:
 *   全部可休眠标签处理完成后兑现的 Promise。
 * Raises:
 *   Error: 分组无效、查询失败或部分标签休眠失败时抛出；单个失败不终止批量处理。
 */
export async function discardTabGroup(
  tabs: Pick<typeof chrome.tabs, "query" | "discard">,
  groupId: number,
): Promise<void> {
  assertValidTabGroupId(groupId);
  let members: chrome.tabs.Tab[];
  try {
    members = await tabs.query({ groupId });
  } catch (cause) {
    throw new Error("无法读取分组标签页", { cause });
  }
  let failures = 0;
  for (const tab of members) {
    if (tab.id === undefined || tab.active || tab.discarded) continue;
    try {
      await tabs.discard(tab.id);
    } catch {
      failures += 1;
    }
  }
  if (failures > 0) throw new Error(`${failures} 个标签页无法休眠，其余标签已处理`);
}
