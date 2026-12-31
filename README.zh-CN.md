# featctl

[English](README.md) · [技术设计](docs/TECH-DESIGN.zh-CN.md) · [v0.5 设计方案](docs/featctl-v0.5.zh-CN.md)

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

featctl 为 Claude Code、Codex 和 Antigravity 提供七条 CLI 命令（`v0.8.0`）和一套 Skill。Skill 在上下文层面分离 Designer、Builder 与独立 Checker：Designer 与人对齐业务目标和验证方案，Builder 推荐在干净会话/子 Agent 中严格按契约实现，独立的 Checker 在看不到 Builder 自述理由的环境中对实际提交做对抗式审计。CLI 把验证结果、基线预检与审计结论绑定到精确提交，发布 Draft PR，永不自动合并。

## 开始使用

需要 Python 3.12+、Git（推荐 2.38+ 以支持 `merge-tree` 预检）、Bash 和 macOS 或 Linux。运行时零第三方依赖。远端发布需要 `origin` 及已登录的 `gh` 或 `glab`。

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

Runtime 可选 `claude`、`codex`、`antigravity`。离线演练使用 `--forge local`。在生成的 `.featctl.toml` 中填入项目已有的验证命令（`l1_command`、`l2_command`、`l3_e2e_command`、`scoped_test_map`、`migration_paths`）。检查并提交初始化文件后再开分支。升级后再次执行 `init --runtime …` 刷新 Skill，省略 `--force` 即可保留现有配置。

给 Agent 一段业务目标并要求使用 `/featctl EXPORT-7`。Agent 会在 `.featctl/EXPORT-7/outcome.md` 写下成功条件和验证办法。只有需要讨论交互时才制作 Mock（`design-mock.html`），纯后端可以只用 Markdown。

```markdown
# EXPORT-7: 导出重试
## Outcome
- 导出超时后，worker 重启仍能完成交付。
## Invariants
- [INV-01] 每个导出 ID 最多被接收端接受一次。
## Non-Goals
- 不改导出文件格式。
## Verification
- [INV-01] 首次接受后丢弃响应，重启并重放。允许多次发送，可控接收端最终只接受一次。
```

## Agent 使用的命令

```bash
featctl new EXPORT-7 --tier 2 --worktree   # 自动拉取 origin/<base>（可 --no-fetch）并持久化 base-ref
# 完成 outcome.md，获得人明确确认后才记录审批
featctl preview EXPORT-7 --stage design --approve
# 在干净 Builder 上下文中实现，新增测试标注 [INV-xx]，并在干净工作区提交
featctl check EXPORT-7                     # 若配置了 [checker].command，在临时 detached worktree 中隔离执行 Checker
# 若使用独立 Checker 会话/子 Agent：先生成不含 Builder 理由的审计包，再由独立 Checker 记录结论：
# featctl check EXPORT-7 --pack
# featctl check EXPORT-7 --result-file verdict.json --pack-sha <sha>
# 远端发布前推送已验证分支
featctl bundle EXPORT-7 --explain --summary "接收端接受一次，Reload 等待 CI。"
featctl ship EXPORT-7 --dry-run
featctl ship EXPORT-7
featctl learn EXPORT-7 --note "按接收端接受次数验收，区分发送尝试次数。"
```

- `new --worktree` 默认自动 `fetch origin/<base>` 从最新远端基线切分支（离线自动降级并告警，可用 `--no-fetch` 关闭），并把解析出的基线持久化到 `.featctl/<id>/base-ref`，确保后续 `check`、`bundle`、`ship` 全程对齐同一基线。
- `check` 实现 Builder/Checker 独立分离：生成幂等、不含 Builder 自述理由和 `agent_summary` 的审计包（`checker-pack.json`、`checker-diff.patch`、`checker-prompt.md`）；存在上轮 `request_changes` 时自动附带增量 diff（`checker-incremental.patch`）与 `prior_findings`；支持在临时只读 detached worktree 中运行 `[checker].command`，并将结论绑定到精确 `HEAD`（新提交后自动标为 `stale`）。当前提交的 `request_changes`（含同 `HEAD` 重复打包或删包）始终阻断 `ship`；仅在显式配置 `[checker] enforce = true` 时才要求本地 Checker 通过后再发 Draft PR。
- `preview --stage live` 可以执行 smoke check。新设计审批不能由 Live Approval 代替。
- `bundle` 执行 L1–L4 验证，将测试 `[INV-xx]` 引用与 Checker 通过的探针统一汇入不变量覆盖矩阵，对 Tier 2/3 未配置验证命令或 0% 覆盖输出显式 `warnings`，并执行只读 `merge_preflight`（`git merge-tree -z` 合并冲突预检 + 分支新增迁移重复序号检测，兼容 `.up`/`.down` 成对迁移、非 ASCII 路径及 SHA-1/SHA-256 仓库）。开发期可用 `bundle --scoped`，最终在干净工作区重新 bundle 并检查 `ready_to_ship`、`blockers` 与 `warnings`。
- `ship` 复查本地输入、附件和 `merge_preflight`；实际远端发布还会核对 `origin` 上已推送的分支与目标基线。Draft 可以触发 CI，关键场景待验证时不能宣称验收完成。
- 从 v0.4 升级可沿用 TOML 和在途审批，旧 bundle 需要重新生成。旧审批标注为 legacy，下一次设计确认时升级。

详见[技术设计](docs/TECH-DESIGN.zh-CN.md)与[验证方法指南](featctl/skill/references/verification.md)。本地运行 `python3 -m unittest discover -s tests -v`，其他开发检查见 [Contributing](CONTRIBUTING.md)。

[MIT License](LICENSE)
