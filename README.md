# 人话翻译器

把行业黑话、专业术语和绕口表达，直接翻译成好懂的大白话。

[![从 Chrome 应用商店安装](https://img.shields.io/badge/Chrome%20应用商店-立即安装-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chrome.google.com/webstore/detail/opkeilhfflnbncnllnhlobmpiokpebgn)

[查看图文介绍](https://d2z2v73sq553e.ok.kimi.link)

> 安装后需填写自己的 AI 接口与 API Key，详见[快速上手](#快速上手)。

![人话翻译器：把黑话翻译成人话](store-assets/02_store_marquee_1400x560.png)

## 它能帮你做什么

- **网页划词，随手解释**：选中看不懂的词或句子，通过浮动操作栏、右键菜单或快捷键直接弹出解释，默认结合所在段落语境；也支持开启「三棱镜模式」，一次给出直白人话、向上汇报、犀利真相三种视角。
- **侧边栏追问与通读网页**：支持多会话连续追问、引用回复继续问、图片多模态解读、选中网页元素截图提问，以及将当前网页正文分段导入侧栏按需提取重点；普通提问时还会自动穿插图表、对比表或步骤卡片辅助理解。
- **问题目录**：侧边栏顶部点「目录」，可以从当前对话的问题列表跳回原问答，不会重发问题或清空草稿。
- **在原对话引用追问**：在 ChatGPT、Gemini、Kimi 的已打开对话里选中回复，点「追问」把原文追加到该网站输入框。保留已写草稿，由你决定什么时候发送。「设置 → 划词与交互」可独立开关网站追问与划词常用操作。
- **黑话生词本与原文下划线**：收藏过的术语会在保存的原文位置留下下划线，下次回到同一网页点一下就能直接看本地释义，零额外模型调用；在侧栏提问时也可主动勾选相关生词带给模型，让解释更贴合你的业务语境。
- **按需 DeepSeek 联网查证**：使用 DeepSeek 官方 Flash 接口时，侧栏点亮「联网查证」后持续开启，再点关闭；弹窗仍按单次开启。可搜索实时信息、读取主动贴出的公开链接并展示来源；默认关闭，不附带历史对话、生词本或当前网页地址。
- **进度同步草稿**：可将选中文字整理成结构化的进度同步草稿，缺日期会自动标出待确认，支持预览和手动复制，绝不替你自动发送。

<details>
<summary>展开查看功能预览图（5 张）</summary>

#### 把复杂表达讲清楚
![行业黑话与通俗解释示意](store-assets/04_feature_jargon_to_plain_1280x800.png)

#### 网页划词，随手解释
![网页划词翻译与浮动操作栏示意](store-assets/05_feature_selection_toolbar_1280x800.png)

#### 图片解读与深度思考
![多模态图片解读与深度思考示意](store-assets/06_feature_multimodal_reasoning_1280x800.png)

#### 收藏术语，积累自己的生词本
![黑话生词本与知识积累示意](store-assets/07_feature_jargon_vault_1280x800.png)

#### 本地保存，自选模型
![本地存储与多模型接入示意](store-assets/08_feature_local_security_models_1280x800.png)

</details>

## 快速上手

1. **安装扩展**：前往 [Chrome 应用商店](https://chrome.google.com/webstore/detail/opkeilhfflnbncnllnhlobmpiokpebgn) 点击添加。
2. **填写 API Key**：点击浏览器右上角扩展图标进入「设置」，选择服务商并填入你自己的 API Key，点「测试连接」通过后保存即可。
   - 内置预设：DeepSeek（默认 `deepseek-flash`）、智谱 AI (GLM)、火山引擎、月之暗面 (Kimi)、OpenRouter、通义千问，也支持任意兼容 Chat Completions 流式接口的自定义地址。
   - 图片解读和网页元素截图问答需要选择支持视觉输入的模型。
3. **开始使用**：

| 操作 | 触发方式 |
|---|---|
| 网页划词翻译 | 选中文字后点选区浮动栏，或右键「人话翻译」，或按 `Alt+D`（macOS：`Option+D`） |
| 打开 / 收起侧边栏 | 按 `Alt+S`（macOS：`Option+S`）或点划词栏「侧边栏追问」 |
| 弹窗快译 / 贴图解读 | 点击扩展图标打开 Popup，输入文字或 `Ctrl/Cmd+V` 粘贴图片 |
| 回顾对话主线 | 点侧栏「回顾对话主线」直接发送；在「设置 → API 与模型 → 提示词设置」可编辑或恢复默认提示词 |
| 调整扩展字号 | 在侧栏、Popup 或设置页按 `Cmd/Ctrl + +`、`Cmd/Ctrl + -`、`Cmd/Ctrl + 0` |

## 隐私与数据

- **无中转服务器**：扩展直接请求你配置的模型服务，待解释的文字或图片仅发往所选服务商。
- **敏感数据仅留本机**：API Key、生词本、网页原文标注和翻译历史只保存在当前浏览器本地，不参与 Chrome 账号同步。
- **问题诊断自动脱敏**：设置页可临时开启 30 分钟诊断日志排查异常，密钥与正文内容会自动脱敏。完整说明见 [PRIVACY.md](PRIVACY.md)。

## 本地开发

本项目基于 WXT、React 19、TypeScript 与 Chrome Extension Manifest V3，统一使用 [Bun](https://bun.sh/) 管理依赖与脚本：

```bash
bun install                 # 安装依赖
bun run dev                 # 启动 Chrome 开发模式（Firefox 用 bun run dev:firefox）
bun run build               # 构建扩展到 .output/chrome-mv3/
bun run zip                 # 打包发布 ZIP
bun run compile             # TypeScript 类型检查
bun run test                # 运行单元测试、集成测试与组件测试
bun run test:e2e            # 构建并运行 Playwright 扩展端到端测试
```

本地调试加载方式：打开 `chrome://extensions/` → 开启右上角「开发者模式」→ 点击「加载已解压的扩展程序」→ 选择 `.output/chrome-mv3/`。

## 详细文档

- [v26.11.29 发布说明](docs/release-26.11.29.md)
- [网页生词标注说明](docs/inline-glossary-v2.md)
- [DeepSeek 联网查证说明](docs/deepseek-web-check.md)
- [网页元素截图问答说明](docs/element-multimodal.md)
- [请求超时与保活机制](docs/request-timeout-guard.md)
- [测试分层与回归指南](tests/README.md)

## License

MIT
