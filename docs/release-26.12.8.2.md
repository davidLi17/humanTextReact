# 26.12.8.2

网页划词后，可直接点「举个例子」「说人话」在原来的浮窗里得到结果；「有啥区别」「为什么」收进「更多」。原有浮窗翻译、侧栏追问和复制继续保留。

设置页「交互偏好设置 → 划词预设提示词」支持增删、改名、改提示词、上移下移和恢复默认。前两个有效预设直接显示，其他有效预设放进更多；删空后不再显示预设和更多。修改自动保存，也随现有数据备份一起导出和恢复。升级时没有这项设置的用户自动获得默认四个，主动删空会保留空列表。

预设沿用 MESSAGE_TYPES.TRANSLATE、PopupManager 和原有选中文字/段落上下文处理，只替换单次请求的系统提示词。预设会跳过生词本旧解释、关闭本次多棱镜格式，避免盖过用户选择的意图；已开启的联网查证继续生效，并保留预设提示词。失败后点击重试仍使用原预设和原选区。设置中的提示词是直接的指令，选中文字由程序单独附带，无需填写占位符。

实现来源：`entrypoints/content/selectionActionBar.ts`（划词与请求）、`entrypoints/content/popupManager.ts`（浮窗和重试）、`entrypoints/background/translationService.ts`（模型消息）、`entrypoints/shared/settingsUtils.ts` 与 `dataBackup.ts`（设置和备份）。新增预设定义在 `entrypoints/shared/selectionPresets.ts`。

本地 Windows 上使用 Bun 1.4.3 验证：8 份相关测试共 98 条通过，Options 设置页组件测试 20 条通过，TypeScript 检查与 Chrome ZIP 构建通过。`bun run test:e2e:built --grep '划词预设在嵌套 Shadow DOM'` 的 1 条真实扩展测试通过，只访问本地固定页面与模拟模型服务，检查三层 Shadow DOM 选区的四个按钮、实际请求提示词和浮窗结果。没有进行 AI 界面试玩或盲测，也没有调用真实付费模型判断文字质量。远端 CI 与发布结果另以交付 PR 和 Actions 运行记录为准。

本次只同步修改 package.json 与 wxt.config.ts 的版本字段，不调整依赖、权限或构建方式。使用标签 `v26.12.8.2` 触发现有商店发布流程。工作流提交审核成功与商店公开上线分别记录；若已有版本待审核，沿用现有阻断规则。
