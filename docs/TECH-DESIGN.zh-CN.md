# featctl v0.8 · 技术设计

[English](TECH-DESIGN.md) · [v0.5 设计方案与案例](featctl-v0.5.zh-CN.md) · [Skill](../featctl/skill/SKILL.md)

## 职责边界

Agent 在写生产代码前选择验证场景、独立的 Oracle 和实际环境。仓库负责提供测试工具、数据、配额和 CI。CLI 不代替仓库选测试策略、不驱动浏览器、不调度 reviewer、不轮询 CI、不自动合并；它专注于把验证证据、Designer/Builder/Checker 隔离审计与只读基线预检绑定到精确提交后发布 Draft PR。

## Feature 状态文件（`.featctl/<id>/`）

- `outcome.md`：记录 Outcome、Invariants（`[INV-xx]`）、Non-Goals 和 Verification 列表。CLI 只执行仓库配置里的验证命令。
- `base-ref`（由 `new --worktree` 写入）：持久化解析出的最新基线（如 `origin/main`），确保 `check`、`bundle`、`ship` 全程按同一基线做 diff、快照、预检与远端核验。
- `preview.json`：记录已批准的 `outcome.md` 摘要及可选 Mock（默认 `design-mock.html`）路径与摘要。实现 commit 不影响审批；修改已批准字节需恢复或重新确认修订设计。
- `checker-pack.json`、`checker-diff.patch`、`checker-prompt.md`（以及复审轮自动生成的 `checker-incremental.patch`）：绑定到 `HEAD` 与已批准输入的幂等、无 Builder 理由审计包。`checker-review.json` 记录独立 Checker 的结构化结论（`approve` / `request_changes`）、探针明细、缺陷列表与历史轮次。
- `evidence-bundle.json`（schema 5）：记录 L1–L4 结果、统一不变量覆盖矩阵（测试 `[INV-xx]` 引用 + Checker 通过探针）、`merge_preflight`、本地视觉证据摘要、`warnings`、`blockers` 与可选 `agent_summary`。最终打包前后工作区必须干净。

## Runner 输出契约

沿用 `.featctl.toml` 中的 `l1_command`、`l2_command`、`l3_e2e_command` 在仓库中调用 Bash。必跑项失败必须返回非零退出码；stdout 最后一行可选输出：

```json
{"checks":[{"inv":"INV-01","case":"lost_ack","status":"pass","observed":"accepted=1","artifact":"artifacts/retry.json"}]}
```

每条结果提供 `inv`、`case`、`status`，可选补充 `state`、`observed`、`artifact` 字符串。附件路径相对 Feature 目录，仅接受 `artifacts/` 下非空普通文件，禁止符号链接。报告中的 `fail` 即使退出码为 0 也会阻断发布；跳过、xfail、pending 和格式错误均不能算作通过。

## 独立 Checker（`featctl check`）

- **上下文隔离**：`checker-pack.json` 与 `checker-prompt.md` 严格排除 Builder 自述理由、对话历史与 `agent_summary`。若配置了 `[checker].command`，`featctl check <id>` 会在临时只读 detached worktree（固定在 `HEAD`）中隔离执行 Checker，并拒绝任何对受跟踪文件的修改。
- **增量复审与幂等**：若上一轮在祖先提交上存在 `request_changes`，`check --pack` 自动生成 `checker-incremental.patch`（`prev_commit..HEAD`）并列出 `prior_findings`，让复审轮聚焦修复与回归。同一 `HEAD`、相同输入下重复运行 `check --pack` 保持 `incremental` 与 `pack_sha256` 完全幂等。
- **提交绑定**：任何新提交或已批准输入改动都会将旧结论标为 `stale`。当前提交的 `request_changes`（包括同 `HEAD` 下因删包/改包产生的 `stale` 拒绝结论）始终阻断 `ship`；如需本地发 Draft PR 前强制要求 Checker `approve`，在 `.featctl.toml` 中配置 `[checker] enforce = true`。

## Draft 发布门禁（`bundle` & `ship`）

- **风险分级**：取 `outcome.md` 声明与 `risk_rules` 命中路径中的更高者（`tier_1` / `tier_2` / `tier_3`）。Tier 2/3 或启用设计阶段时需要人工 Design Approval。
- **验证层与告警**：L1/L2/L3 任一失败或 smoke 失败阻断发布；缺少环境变量在本地记为 `skipped_env`，在 CI 中失败；Tier 3 要求完整 L2 通过；Tier 2/3 的 L3 若上报 mutation 分数需满足 `mutation_min_kill_rate`。Tier 2/3 若 L1/L2/L3 全未配置或覆盖率为 0%，会在 JSON 和 PR Decision View 顶部输出显式 `warnings`。
- **合并与迁移预检**：`bundle` 与 `ship` 均执行只读 `git merge-tree -z --write-tree --name-only` 对比目标基线（优先 `origin/<base>`，否则 `<base>`）。存在合并冲突、Git 预检失败，或本分支在 `verification.migration_paths` 下引入同目录同数字前缀冲突（自动把 `.up`/`.down` 与 `_up`/`_down` 识别为同一逻辑迁移，支持非 ASCII 路径和 SHA-1/SHA-256 仓库，忽略主干未触碰的历史遗留重号）时，直接阻断 `ship`。
- **视觉证据**：`require_visual_evidence = "auto"` 在命中 UI 路径或存在 Mock 时要求 `.featctl/<id>/artifacts/` 下存在非空截图或视频。
- **远端安全**：`ready_to_ship` 仅决定 Draft PR 发布资格。`ship --dry-run` 复查本地证据、预检与隐私扫描；实际远端发布通过 `git ls-remote` 再次核对 `origin` 上的分支与基线。最终合并策略由仓库 CI 管控。
