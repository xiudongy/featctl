# featctl

[English](README.md) · [技术设计](docs/TECH-DESIGN.zh-CN.md) · [v0.5 设计方案](docs/featctl-v0.5.zh-CN.md)

**Define success. Design verification. Build cleanly. Audit independently. Ship with evidence.**

featctl 为 Claude Code、Codex 和 Antigravity 提供七条 CLI 命令和一套 Skill。Skill 在架构上分离 Designer、Builder 与独立 Checker：Builder 按事先确认的验证方案实现并提交，独立的 Checker 在看不到 Builder 自述理由的干净上下文中对实际提交做对抗式审计。人用自然语言确认业务承诺。CLI 把验证和审计证据绑定到实际提交，发布 Draft PR，永不自动合并。

## 开始使用

需要 Python 3.12+、Git、Bash 和 macOS 或 Linux。运行时零第三方依赖。远端发布需要 `origin` 及已登录的 `gh` 或 `glab`。

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

Runtime 可选 `claude`、`codex`、`antigravity`。离线演练使用 `--forge local`。在生成的 `.featctl.toml` 中填入项目已有的测试命令。检查并提交初始化文件后再开分支。升级后再次执行 `init --runtime …` 刷新 Skill，省略 `--force` 即可保留现有配置。

给 Agent 一段业务目标并要求使用 `/featctl EXPORT-7`。Agent 会在 `.featctl/EXPORT-7/outcome.md` 写下成功条件和验证办法。只有需要讨论交互时才制作 Mock，纯后端可以只用 Markdown。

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
featctl new EXPORT-7 --tier 2        # 在 Feature 分支执行，或加 --worktree 并进入返回的工作树
# 完成 outcome.md，获得人明确确认后才记录审批
featctl preview EXPORT-7 --stage design --approve
# 实现、验证并在干净工作区提交
featctl check EXPORT-7               # 若配置了 [checker].command，在临时 detached worktree 中隔离执行 Checker
# 若使用独立 Checker 会话/子 Agent：先生成不含 Builder 理由的审计包，再由独立 Checker 记录结论：
# featctl check EXPORT-7 --pack
# featctl check EXPORT-7 --result-file verdict.json --pack-sha <sha>
# 远端发布前推送已验证分支
featctl bundle EXPORT-7 --explain --summary "接收端接受一次，Reload 等待 CI。"
featctl ship EXPORT-7 --dry-run
featctl ship EXPORT-7
featctl learn EXPORT-7 --note "按接收端接受次数验收，区分发送尝试次数。"
```

- `check` 实现 Builder/Checker 架构分离：生成不含 Builder 自述理由和 `agent_summary` 的确定性审计包（`checker-pack.json`、`checker-diff.patch`、`checker-prompt.md`），支持在临时只读 detached worktree 中运行 `[checker].command`，并将结构化结论（`approve`/`request_changes`、实际执行的 `checks_run`、分级 `findings`）绑定到精确的提交和设计输入。Tier 2/3 及修改 `protected_invariant_paths` 的变更默认要求独立 Checker 通过；任何层级一旦 `request_changes` 都会阻断发布，直至修复提交并重新通过审计。
- `preview --stage live` 可以执行 smoke check。新设计审批不能由 Live Approval 代替。
- 开发时可以用 `bundle --scoped`。脏工作区的结果只供调试，`--committed-only` 也一样。最终提交后，在干净的工作区重新 bundle。命令成功后仍要看 `ready_to_ship` 和 `blockers`。
- `ship` 复查本地输入和附件。实际远端发布还会核对已推送的分支和目标。Draft 可以触发 CI，关键场景待验证时不能宣称验收完成。
- 从 v0.4 升级可沿用 TOML 和在途审批，旧 bundle 需要重新生成。旧审批标注为 legacy，下一次设计确认时升级。

详见[验证方法指南](featctl/skill/references/verification.md)与[交付规则](docs/TECH-DESIGN.zh-CN.md)。本地运行 `python3 -m unittest discover -s tests -v`，其他开发检查见 [Contributing](CONTRIBUTING.md)。

[MIT License](LICENSE)
