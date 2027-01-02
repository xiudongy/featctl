# featctl

[官网](https://feat.xiaoxiaodong.ai/) · [English](README.md) · [技术设计](docs/TECH-DESIGN.zh-CN.md)

**给 Claude Code、Codex 和 Antigravity 加上一套开发护栏：先对齐目标，再隔离写代码，换人独立挑刺，带着证据发 Draft PR。**

## 为什么不只靠 `CLAUDE.md` 写几条规则？

只靠 Prompt 提醒，对话一长 AI 照样会跳过确认、自己给自己打满分，或者口头说「测试通过」。**featctl** 把关键节点做成了硬门禁——条件不满足，发不出 PR：

| 直接让 AI 写功能 | 加上 featctl 之后 |
| --- | --- |
| 没对齐目标就改了几十个文件，返工成本高 | **先拍板再动工**：先给你一份 10 行验收清单，点头后才写代码 |
| 写代码和审查在同一个上下文，容易自圆其说 | **换人独立挑刺**：由看不到写代码过程的全新审查者按需求找漏洞 |
| 嘴上说「测过了」，不知道到底验了什么 | **逐条挂钩证据**：自动跑你的测试，把每条需求的验证结果写进 PR |
| 推上去才发现冲突、数据库迁移重号，甚至漏出密钥 | **发前自动体检**：提前拦截合并冲突、迁移重号和 `.env` 密钥泄露 |

## 用起来是什么体验？

整个过程你只需要介入两次：**开工前确认清单，完工后审 Draft PR。**

**1. 像平时一样提需求**
> `/featctl 让导出任务超时重启后能安全重试，且接收方不会重复收到同一条数据`

**2. 花 30 秒确认一份简短清单**
AI 不会立刻改动你当前手头的代码，而是先起草一份验收清单给你确认（涉及界面时还会先给你看草图）：

```markdown
# export-retry: 导出重试
## Outcome
- 导出超时后，worker 重启仍能完成交付。
## Invariants
- [INV-01] 每个导出 ID 最多被接收端接受一次。
## Non-Goals
- 不改导出文件格式。
## Verification
- [INV-01] 首次接受后丢弃响应，重启并重放。验证接收端最终只接受一次。
```

有偏差就让它改，没问题直接回复**「可以，开始做」**。

**3. 其余交给 AI，最后你只管看 Draft PR**
你确认后，AI 会在隔离目录里完成编码和补测试（不打乱你当前手头的改动），交由独立的审查者挑刺复查，跑完项目测试并做好冲突、迁移和密钥检查，最后为你建一个 **Draft PR（草稿）**——**永远不会自动合并**。

<details>
<summary>点击查看最终生成的 Draft PR 示例</summary>

```markdown
## export-retry: 导出重试

- **Risk Tier**: `tier_2`
- **Verified Commit**: `a1b2c3d4e5f6` (base `9f8e7d6c5b4a`)
- **Design Alignment**: `outcome.md` (approved by `human:alice` at `2026-12-31T09:00:00Z` (rev 1))

### Invariant Coverage Matrix (1/1)
| ID | Covered | Test file refs | Checker probes |
| :--- | :--- | :--- | :--- |
| `INV-01` | `yes` | `tests/test_export_retry.py` | `replay_after_dropped_ack` |

- **Merge & Migration Preflight** (`origin/main`): `pass`

### Verification Summary
| Layer | Status | Details |
| :--- | :--- | :--- |
| L1 Static & Contracts | `pass` | 1420ms |
| L2 Invariants & Property Tests | `pass` | 2850ms |

### Independent Checker Review
- **Verdict**: `approve` by `checker:codex` (commit=`a1b2c3d4e5f6`)
- **Prior Rounds (1)**: `request_changes` @ `778899a` (1 findings)

### Rollout & Rollback
- **Feature Flag**: `export_retry_enabled`
- **Rollback**: `flags set export_retry_enabled off`
```

</details>

## 快速开始

需要 macOS / Linux、Python 3.12+、Git（建议 2.38+）和 `uv`（发远程 PR 需本机已登录 `gh` 或 `glab`）。

```bash
# 安装并接入你的项目（只需做一次）
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

- `--runtime` 换成你的工具：`claude`、`codex` 或 `antigravity`。
- 想先离线试用、不连 GitHub/GitLab？把 `--forge github` 换成 `--forge local`。

然后在 AI 对话里直接输入 `/featctl <你的需求>` 即可。

*(提示：如需让 featctl 自动执行项目测试，可在生成的 `.featctl.toml` 中填上测试命令；初始化改动请提交并推送到默认主分支，以便后续隔离环境继承。)*

## 常见问题

**那个「独立审查者」是怎么工作的？需要额外配模型吗？**
不用。默认会由你的 AI 工具拉起一个全新的子代理/会话，只看需求和最终改动独立挑刺；如果你希望自动调用另一个 CLI（比如用 Codex 审 Claude 写的代码），也可以在 `.featctl.toml` 里指定审查命令。

**能不能强制要求每次审查必须通过才能发 PR？**
默认情况下，审查打回未修复就会阻止发 PR；如果想更严格，要求每次最新提交都必须拿到审查通过才允许发 PR，在 `.featctl.toml` 的 `[checker]` 下开启 `enforce = true`。

**以后怎么升级？**
运行 `uv tool install --force git+https://github.com/xiudongy/featctl.git`，再在项目里跑一次 `featctl init --runtime <你的工具>` 即可（不会覆盖你已有的 `.featctl.toml`）。

## 更多文档与贡献

- 完整配置项、门禁规则与架构细节见[技术设计](docs/TECH-DESIGN.zh-CN.md)和[验证方法指南（英文）](featctl/skill/references/verification.md)。
- 本地运行测试：`python3 -m unittest discover -s tests -v`，贡献规范见 [Contributing](CONTRIBUTING.md)。
- 10 语言官网：[feat.xiaoxiaodong.ai](https://feat.xiaoxiaodong.ai/)（静态站源码与 Cloudflare 发布清单见 [site/README.md](site/README.md)）。

[MIT License](LICENSE)
