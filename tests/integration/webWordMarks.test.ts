import { expect, test } from "bun:test";
import { lookupWebWordMark, openWebWordMark, removeWebWordMark, saveAnchoredWord } from "../../entrypoints/background/webWordMarks";
import { JARGON_STORAGE_KEY } from "../../entrypoints/shared/jargonTypes";
import { updateJargonItem } from "../../entrypoints/shared/jargonStorage";
import { WEB_WORD_MARKS, WEB_WORD_PENDING } from "../../entrypoints/shared/webWordMarks";
import { preserveGlobals, setTestGlobal } from "../helpers/testEnvironment";

test("跨站保存只加标注，共用释义，切页和删除不影响其他标注", async () => {
  const restore = preserveGlobals("browser", "chrome", "fetch");
  const local: Record<string, any> = {}, session: Record<string, any> = {};
  const urls = new Map([[1, "https://www.baidu.com/a"], [2, "https://zhuanlan.zhihu.com/b"]]);
  const localArea = {
    get: async (key: string) => ({ [key]: structuredClone(local[key]) }),
    set: async (values: any) => { Object.assign(local, structuredClone(values)); },
  };
  const sidePanel = { setOptions: async () => {}, open: async () => {} };
  setTestGlobal("chrome", { sidePanel });
  setTestGlobal("browser", {
    sidePanel,
    storage: { local: localArea, session: { set: async (value: any) => Object.assign(session, value) } },
    runtime: { id: "ext", getURL: (path: string) => `chrome-extension://ext/${path.replace(/^\//, "")}` },
    tabs: { get: async (id: number) => ({ id, url: urls.get(id) }) },
  });
  setTestGlobal("fetch", () => { throw new Error("No model requests allowed"); });
  const sender = (id: number) => ({ id: "ext", frameId: 0, url: urls.get(id), tab: { id, url: urls.get(id) } }) as any;
  const panel = (id: number) => ({ id: "ext", url: `chrome-extension://ext/sidepanel.html?tabId=${id}` });
  const anchor = (id: number) => ({ page: urls.get(id), text: "GMV", before: "本月", after: "同比上涨" });
  try {
    const a = await saveAnchoredWord({ term: "GMV", explanation: "商品交易总额" }, anchor(1), sender(1));
    const b = await saveAnchoredWord({ term: "gmv", explanation: "此页口径不得覆盖" }, anchor(2), sender(2));
    expect(a.marked && b.marked).toBe(true);
    expect(a.item.id).toBe(b.item.id);
    expect(local[JARGON_STORAGE_KEY]).toHaveLength(1);
    expect(local[WEB_WORD_MARKS]).toHaveLength(2);
    const [bm, am] = local[WEB_WORD_MARKS];
    expect(await openWebWordMark({ markId: am.id }, sender(1))).toEqual({ success: true });
    expect(session[WEB_WORD_PENDING(1)].id).toBe(am.id);
    expect(await lookupWebWordMark({ markId: am.id }, panel(1))).toMatchObject({ item: { explanation: "商品交易总额" } });
    expect(await lookupWebWordMark({ markId: bm.id }, panel(2))).toMatchObject({ item: { explanation: "商品交易总额" } });
    expect(await lookupWebWordMark({ markId: am.id }, sender(1))).toEqual({ success: false });
    expect(await lookupWebWordMark({ markId: am.id }, panel(2))).toEqual({ success: false });
    await updateJargonItem(a.item.id, { explanation: "成交了多少钱" });
    expect(await lookupWebWordMark({ markId: am.id }, panel(1))).toMatchObject({ item: { explanation: "成交了多少钱" } });
    expect(await lookupWebWordMark({ markId: bm.id }, panel(2))).toMatchObject({ item: { explanation: "成交了多少钱" } });
    expect(await removeWebWordMark({ markId: am.id }, panel(1))).toEqual({ success: true });
    expect(local[WEB_WORD_MARKS]).toEqual([bm]);
    expect(local[JARGON_STORAGE_KEY]).toHaveLength(1);
    urls.set(2, "https://zhuanlan.zhihu.com/another");
    expect(await lookupWebWordMark({ markId: bm.id }, panel(2))).toEqual({ success: false });
  } finally { restore(); }
});
