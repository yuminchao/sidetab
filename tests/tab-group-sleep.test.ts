import { describe, expect, it, vi } from "vitest";
import { discardTabGroup } from "../src/sidepanel/tab-group-sleep";

describe("分组一键休眠", () => {
  it("只休眠目标分组的后台未休眠标签，保留活动标签", async () => {
    const query = vi.fn().mockResolvedValue([
      { id: 1, active: true },
      { id: 2, discarded: true },
      { id: 3 },
      { id: 4 },
    ]);
    const discard = vi.fn().mockResolvedValue({});
    await discardTabGroup({ query, discard }, 7);
    expect(query).toHaveBeenCalledWith({ groupId: 7 });
    expect(discard.mock.calls).toEqual([[3], [4]]);
  });

  it("个别失败后继续休眠其余标签，并报告失败数量", async () => {
    const query = vi.fn().mockResolvedValue([{ id: 3 }, { id: 4 }]);
    const discard = vi.fn().mockRejectedValueOnce(new Error("closed"))
      .mockResolvedValueOnce({});
    await expect(discardTabGroup({ query, discard }, 7)).rejects.toThrow("1 个标签页无法休眠");
    expect(discard.mock.calls).toEqual([[3], [4]]);
  });

  it("空分组不调用休眠接口", async () => {
    const discard = vi.fn();
    await discardTabGroup({ query: vi.fn().mockResolvedValue([]), discard }, 7);
    expect(discard).not.toHaveBeenCalled();
  });
});
