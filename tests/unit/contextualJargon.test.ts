import { describe, expect, test } from "bun:test";
import { matchContextualJargon, formatJargonReferences, sanitizeJargonReferences, resolveSelectedJargonReferences } from "../../entrypoints/shared/contextualJargon";
import type { JargonItem } from "../../entrypoints/shared/jargonTypes";
import { normalizeJargonItem } from "../../entrypoints/shared/jargonStorage";
import { buildMessagesPayload } from "../../entrypoints/background/translationService";

function item(term: string, overrides: Partial<JargonItem> = {}): JargonItem {
  return { id: "id-" + term, term, explanation: term + "释义", tags: [], category: "通用",
    createdAt: 1, updatedAt: 1, isStarred: false, ...overrides };
}
const terms = (items: ReturnType<typeof matchContextualJargon>) => items.map(({ term }) => term);

describe("contextual glossary", () => {
  test("literal terms and case-insensitive aliases match without matching inside words", () => {
    const items = [item("GMV", { aliases: ["成交额"] }), item("OK"), item("C++"), item("AI")];
    expect(terms(matchContextualJargon(items, "今年gmv涨了，用了 C++。成交额再看。"))).toEqual(["GMV", "C++"]);
    expect(terms(matchContextualJargon(items, "成交额涨了"))).toEqual(["GMV"]);
    expect(terms(matchContextualJargon(items, "XGMV gmvs OKR C++Builder mail"))).toEqual([]);
  });
  test("scoped entries require an exact HTTP(S) hostname and old entries still work", () => {
    const scoped = item("GMV", { domainScope: ["docs.example.com"] });
    for (const url of [undefined, "https://docs.example.com.evil.test/a", "ftp://docs.example.com", "https://example.com"]) {
      expect(matchContextualJargon([scoped], "GMV", url)).toEqual([]);
    }
    expect(terms(matchContextualJargon([scoped], "gmv", "https://DOCS.EXAMPLE.COM:443/a"))).toEqual(["GMV"]);
    const invalid = normalizeJargonItem({ ...scoped, domainScope: ["https://example.com"] })!;
    expect(matchContextualJargon([invalid], "GMV", "https://example.com")).toEqual([]);
    const legacy = normalizeJargonItem({ term: "GMV", explanation: "交易总额" })!;
    expect(terms(matchContextualJargon([legacy], "gmv"))).toEqual(["GMV"]);
  });
  test("candidate count and serialized budget stay bounded; long entries show an excerpt", () => {
    const items = Array.from({ length: 8 }, (_, index) => item("K" + index));
    expect(matchContextualJargon(items, items.map(({term}) => term).join(" "))).toHaveLength(5);
    expect(matchContextualJargon([item("K", { explanation: "长".repeat(1000) })], "K")[0].explanation).toEndWith("…");
    const raw = items.map((item) => ({ ...item, explanation: "\n".repeat(100) + "x" }));
    const safe = sanitizeJargonReferences(raw);
    expect(JSON.stringify(safe.map(({ term, explanation }) => ({ term, explanation }))).length).toBeLessThanOrEqual(600);
    expect(formatJargonReferences([{ id: "", term: "x", explanation: "y" }])).toBe("");
  });
  test("outgoing glossary selections expire after an edit, removal, unmatch or scope change", () => {
    const gmv = item("GMV", { domainScope: ["docs.example.com"] });
    const context = { selectedText: "今年", paragraph: "今年 GMV", source: { url: "https://docs.example.com/a" } };
    const request = [{ role: "user", content: "这句话什么意思？", selectionContext: context }];
    const approved = matchContextualJargon([gmv], context.paragraph, context.source.url);
    expect(resolveSelectedJargonReferences(approved, [gmv], request)).toEqual(approved);
    for (const entries of [[], [{ ...gmv, explanation: "改过的释义" }], [{ ...gmv, domainScope: ["other.example.com"] }]]) {
      expect(resolveSelectedJargonReferences(approved, entries, request)).toBeUndefined();
    }
    expect(resolveSelectedJargonReferences(approved, [gmv], [{ role: "user", content: "其他问题" }])).toBeUndefined();
    const alteredSource = { ...context, source: { url: "https://other.example.com" } };
    expect(resolveSelectedJargonReferences(approved, [gmv], [{ ...request[0], selectionContext: alteredSource }])).toBeUndefined();
  });
  test("only chosen references reach the outgoing final user message and never change stored input", () => {
    const [gmv, roi] = matchContextualJargon([item("GMV"), item("ROI")], "GMV / ROI");
    const selectionContext = { selectedText: "GMV", paragraph: "GMV / ROI" };
    const messages = [{ role: "user" as const, content: "第一次" }, { role: "assistant" as const, content: "回复" },
      { role: "user" as const, content: "请解释 GMV / ROI", selectionContext }];
    expect(buildMessagesPayload({ messages }).at(-1).content).not.toContain(gmv.explanation);
    const chosen = buildMessagesPayload({ messages, jargonReferences: [gmv] });
    expect(chosen[1].content).toBe("第一次");
    expect(chosen.at(-1).content).toContain(gmv.explanation);
    expect(chosen.at(-1).content).not.toContain(roi.explanation);
    expect(chosen.at(-1).content).not.toContain(gmv.id);
    expect(messages.at(-1)?.content).toBe("请解释 GMV / ROI");
  });
});
