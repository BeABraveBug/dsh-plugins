# dsh-notebook 开发规则

## 项目入口

遵循仓库根目录 `AGENTS.md` 及当前角色的职责文档。开始工作时先核对插件 worktree 和开发分支，再读本目录的 [README.md](README.md) 与任务相关文档。需要了解现有项目时使用 `$aky-project-lifecycle-understand-project`。

## 文档写作

撰写或审查 README、重要注释、公开 API 文档和用户可见文案时，使用 `$aky-project-lifecycle-prose-standard`。多轮编辑、重构或评审后准备提交、开 PR 或合并时，使用 `$aky-project-lifecycle-trim-cot-leakage` 检查受影响的文本。

## 文档范围

- [1.0.0 功能定稿](docs/designs/final/1.0.0-notebook-functions.md) 与 [1.0.0 UI 定稿](docs/designs/final/1.0.0-notebook-ui.md) 是首版的行为、界面和验收依据。
- [产品调研](docs/product-research.md) 记录参考产品的公开资料和界面观察。实质性产品调研发生变化时更新来源和结论。
- `docs/comments/` 按仓库规则保存插件协作记录。
- [设计方案规范](docs/design-proposals.md) 规定目标版本确认、稿件命名、稿件阶段和各角色的查阅范围。检索或打开设计稿件前，先确认当前角色并阅读该规范。
- [架构](docs/architecture.md) 记录组件职责、数据归属和失败边界；[CHANGELOG](docs/CHANGELOG.md) 记录版本变化。

实现授权按设计方案规范中的交接规则确认。按仓库规则维护后续启用的生命周期文档。
