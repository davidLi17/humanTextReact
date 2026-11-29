import { expect, test } from "bun:test";
import { findWordOffsets, readWordMarks, validateWordAnchor, wordAnchorFromSelection, wordSitePattern } from "../../entrypoints/shared/webWordMarks";

test("一条正则覆盖同族主域及子域，不吃相似域名", () => {
  const pattern = wordSitePattern("www.zhihu.com");
  for (const url of ["https://zhihu.com/a", "https://www.zhihu.com/", "https://zhuanlan.zhihu.com/p/42"])
    expect(pattern.test(url)).toBe(true);
  for (const url of ["https://zhihu.com.evil.test/x", "https://fake-zhihu.com/", "https://evil.test/?zhihu.com"])
    expect(pattern.test(url)).toBe(false);
});

test("同段第二次选中的词可定位，无可靠选区则拒绝猜测", () => {
  const paragraph = "GMV 是旧口径，新口径的 GMV 排除退款。";
  const source = { url: "https://example.com/article" };
  expect(wordAnchorFromSelection({ source, paragraph, selectedText: "GMV" })).toBeUndefined();
  const anchor = wordAnchorFromSelection({ source, paragraph, selectedText: "GMV", wordOffset: paragraph.lastIndexOf("GMV") })!;
  expect(findWordOffsets(paragraph, anchor)).toEqual([paragraph.lastIndexOf("GMV")]);
  expect(findWordOffsets("GMV 是其他值。", anchor)).toEqual([]);
  expect(validateWordAnchor({ ...anchor, page: "javascript:void(0)" })).toBeUndefined();
  expect(readWordMarks([{ ...anchor, id: "mark-1", itemId: "item-1", explanation: "不写入定位记录" }])).toEqual([{ ...anchor, id: "mark-1", itemId: "item-1" }]);
});
