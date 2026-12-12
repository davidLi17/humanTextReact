# 26.12.12

修复网页浮窗翻译后收藏报「无效的网页标注来源」的问题。原来收藏和网页标注共用严格的页面一致性检查，单页跳转后消息来源地址和标签页地址不同会连收藏一起拒绝；现在可信的扩展浮窗或侧栏可以正常保存词条，只有页面和选区匹配时才额外写入网页标注。沿用原有生词本去重与保留释义行为，不修改界面、权限或依赖。

来源：`entrypoints/content/popupManager.ts` 的保存表单通过 `SAVE_JARGON_ITEM` 进入 `entrypoints/background/messageHandler.ts`，由 `entrypoints/background/webWordMarks.ts` 保存。修复只修改最后一处的来源判断，保留网页标注读取、打开及删除的页面检查。

本地 Windows / Bun 1.4.3 验证：

- 新增 bilibili 回归测试在修改前复现 2 次「无效的网页标注来源」，分别覆盖无选区浮窗与带选区收藏。
- `bun test ./tests/integration/popupJargonEditor.test.ts ./tests/integration/webWordMarks.test.ts ./tests/integration/jargonVault.test.js ./tests/unit/webWordMarks.test.ts`：28 条通过、0 条失败。
- 两份修改的测试文件通过定向 TypeScript 类型检查，0 个错误，不生成构建文件；模拟标签页显式使用 Chrome 标签页类型。
- 浮窗测试使用真实表单和后台消息处理器、内存扩展存储，检查成功提示、表单关闭、词条持久保存和来源链接；另覆盖侧栏追问缺少定位、切换页面、当前页标注、去重及无效来源拒绝。
- 没有删除旧测试，没有本地全量测试、整包编译或浏览器实测；未调用真实模型。

package.json 与 wxt.config.ts 同步为 26.12.12。合入主线后，按现有流程推送 `v26.12.12` 标签触发 Chrome Web Store 发布；远端 CI、发布运行、提交审核和商店公开上线的实际状态以 PR 与 Actions 记录为准。本文不代表已经发布或商店已经上线。
