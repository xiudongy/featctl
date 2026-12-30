# featctl v0.5 · Verification First

[English](TECH-DESIGN.md) · [设计方案与案例](featctl-v0.5.zh-CN.md) · [Skill](../featctl/skill/SKILL.md)

## 职责

Agent 在写生产代码前选择场景、独立的 Oracle 和实际环境。仓库提供工具、数据、运行预算和 CI。CLI 不选测试策略、不驱动浏览器、不调度 reviewer、不轮询 CI、不合并。checker actor 只作为复核记录。

## 每个 Feature 的三个核心文件

- `outcome.md` 包含 Outcome、Invariants、Non-Goals 和 Verification 列表。验证计划用自然语言写，CLI 只执行仓库配置里的命令。
- `preview.json` 记录批准时的正文摘要和可选 Mock 的路径与摘要。默认使用已有的 `design-mock.html`，URL 仅辅助预览。实现 commit 不影响审批。已批准文件发生变化，包括空白改动，需要恢复或确认修订。
- `evidence-bundle.json` schema 5 记录仓库结果、本地证据摘要、输入版本和可选 Agent 说明。最终验证前后工作区都要干净。`ship` 复查工作区、HEAD、base ref、merge-base、配置、设计、预览记录和附件。base 向前推进但 merge-base 不变时，分支测试仍可复用。摘要不能证明人员身份或截图时间。

## Runner 输出

沿用 TOML 中的 `l1_command`、`l2_command`、`l3_e2e_command`，在仓库中调用 Bash。验证方法由仓库组合，必跑项失败应返回非零退出码。stdout 最后一行可选输出如下格式。

```json
{"checks":[{"inv":"INV-01","case":"lost_ack","status":"pass","observed":"accepted=1","artifact":"artifacts/retry.json"}]}
```

每条结果提供 `inv`、`case`、`status`，可补充 `state`、`observed`、`artifact` 字符串。附件是相对 Feature 目录的路径，只接受 `artifacts/` 下非空普通文件，禁止符号链接。报告中的 fail 即使退出码为 0 也会阻止发布。跳过、xfail、pending 和格式错误均不能算作通过。runner 不能覆盖 CLI 记录的进程结果和执行范围。未输出 JSON 仍可使用。源码引用和截图存在本身不能证明测试执行过。

## Draft 发布

- 声明和变更路径取更高 Tier。Tier 2/3 或已启用设计需要审批。Tier 1 直接调用 CLI 可省略设计。Skill 每个业务版本确认一次。v0.4 在途审批标为 legacy，旧 bundle 需重新生成。
- 执行失败或 smoke 失败阻止发布。缺少环境在本地标记 `skipped_env`，CI 中失败。Tier 3 要求完整 L2 通过。Tier 2/3 的 L3 若报告 mutation 分数则执行仓库阈值。L4 保护路径提示复核，无强制第二次签字。
- 视觉模式 `auto` 在 UI 路径命中或有 Mock 时要求非空图片或视频。保留 `always` 与 `off`。Agent 核对页面状态和断言。CLI 不上传附件。用 `bundle --summary` 提供可访问的报告链接，发布前检查敏感数据。
- `ready_to_ship` 只判断 Draft 发布条件。`ship --dry-run` 在本地复查证据和对外文本，实际发布再核对 origin 的分支和目标。本地模式无需联网。Agent 继续跟进 PR 触发的 CI，merge policy 由仓库管理。
