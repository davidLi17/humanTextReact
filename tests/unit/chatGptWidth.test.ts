import { expect, test } from "bun:test";
import { chatGptWidthCss, normalizeChatGptWidth } from "../../entrypoints/shared/chatGptWidth";

test("default and invalid values leave the original ChatGPT layout untouched", () => {
  for (const value of [undefined, null, "150", NaN, Infinity, 0, 100]) {
    expect(chatGptWidthCss(value)).toBe("");
  }
});

test("width is limited to 100–150%, using the existing responsive thread width", () => {
  expect(normalizeChatGptWidth(128)).toBe(130);
  expect(normalizeChatGptWidth(999)).toBe(150);
  expect(chatGptWidthCss(125)).toContain("var(--thread-body-max-width) * 1.25");
  expect(chatGptWidthCss(125)).toContain(".thread-scroll-container");
  expect(chatGptWidthCss(125)).toContain("min(100%,");
});
