# Gemini Notebook 产品调研

2026 年 12 月 2 日查阅 Google 官方公告和帮助中心，12 月 3 日在 Chrome 中查看 Gemini Notebook 桌面界面。

## 产品定位

Google 于 2026 年 7 月 16 日将 NotebookLM 更名为 Gemini Notebook。它继续提供独立的研究和学习产品。Gemini 应用也可以创建和打开笔记本，两端同步笔记本资料。 [更名公告](https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/) · [Gemini 应用中的笔记本](https://blog.google/intl/en-ie/products/notebooks-gemini-notebooklm/)

主要使用场景包括用课程资料复习、比较一组研究文献、用团队文档准备培训材料。每本笔记本围绕一个项目组织来源、对话和生成内容，问答的资料范围限定在当前笔记本。 [创建笔记本](https://support.google.com/gemininotebook/answer/16206563?co=GENIE.Platform%3DDesktop&hl=en)

## 用户如何完成一次研究

| 步骤 | Gemini Notebook 的做法 | 官方来源 |
| --- | --- | --- |
| 收集资料 | 上传 PDF、Markdown、纯文本等文件，粘贴文字，或添加网页、符合要求的 YouTube 视频、Google Drive 文件等。导入方式决定来源是副本还是同步版本。 | [添加或发现来源](https://support.google.com/gemininotebook/answer/16215270?co=GENIE.Platform%3DDesktop&hl=en) |
| 限定范围并提问 | 用户选择本次问答使用的来源。答案中的引用支持预览，点击可跳到对应原文，便于核对上下文。 | [使用聊天](https://support.google.com/gemininotebook/answer/16179559) |
| 沉淀结论 | 可以撰写笔记或保存回答。新建笔记会出现在来源列表，选中后可参与后续问答和 Studio 生成。旧版 Studio 笔记可手动转换为来源。 | [创建和添加笔记](https://support.google.com/gemininotebook/answer/16262519?hl=en) |
| 生成学习或汇报材料 | Studio 复用已有来源，生成报告、闪卡、测验、音频或视频概览等。Google 在 2026 年 11 月还宣布将资料生成交互式站点的功能推向 Web。 | [创建笔记本](https://support.google.com/gemininotebook/answer/16206563?co=GENIE.Platform%3DDesktop&hl=en) · [交互式站点公告](https://blog.google/innovation-and-ai/products/gemini-notebook/interactive-sites/) |

Google 还在更名公告中公布了分批推出的云端代码执行，用于基于资料的数据分析。 [更名公告](https://blog.google/innovation-and-ai/products/gemini-notebook/notebooklm-gemini-notebook/)

对 DSH 的产品启发是让资料范围和证据随时可查。用户可以针对同一问题切换来源比较结论，在证据不足时发现资料缺口，再把经核对的答案保存下来。

## 桌面交互观察

- 首页提供搜索、新建、网格和列表视图。
- 笔记本页面左侧为来源，中间为问答，右侧为 Studio。来源和 Studio 可收起。用户在来源列表勾选资料，输入框旁显示已选数量。
- 点击回答中的引用后，左侧切入来源预览，中间保留回答。回答下方可以保存为笔记。来源指南提供自动生成的单份资料摘要。 [使用聊天](https://support.google.com/gemininotebook/answer/16179559) · [来源指南](https://support.google.com/gemininotebook/answer/16215270#summarize-a-source)

dsh-notebook 的范围和验收分别见[1.0.0 功能定稿](designs/final/1.0.0-notebook-functions.md)和[1.0.0 UI 定稿](designs/final/1.0.0-notebook-ui.md)。
