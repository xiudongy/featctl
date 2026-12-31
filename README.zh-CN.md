# featctl

[English](README.md) · [技术设计](docs/TECH-DESIGN.zh-CN.md) · [v0.5 设计方案](docs/featctl-v0.5.zh-CN.md)

**先对齐目标，再动手写代码，换人独立把关，带着证据发 Draft PR。**

**featctl** 为 Claude Code、Codex 和 Antigravity 提供一套省心的功能开发流程——让你不再担心 AI 理解错需求、自己审自己漏掉 Bug、嘴上说测过了却没证据，或者发 PR 时才发现一堆冲突。

## 为什么需要 featctl？

直接让 AI 写一个新功能，经常会遇到这四个头疼的问题：

1. **越写越偏**：还没对齐「做到什么算完成」，AI 就一口气改了几十个文件，最后发现不是你想要的。
2. **自己给自己打满分**：写代码和查代码是同一个上下文，AI 很容易顺着刚才的思路自圆其说，放过明显的边界漏洞。
3. **口头说「测试通过」**：看不到到底跑了哪些测试、每条需求是不是真的验证过。
4. **发 PR 才炸雷**：推上去才发现分支拉旧了有一堆冲突，或者和主干撞了数据库迁移编号。

**featctl** 把这件事拆成清晰的四步：你只需要在关键节点拍板，其余的建分支、写代码、独立挑刺、跑测试和提 Draft PR，全部交给它有序完成。

## 实际用起来是什么体验？

一次完整开发，你只需要介入两次——**开工前确认需求，完工后看 Draft PR**。

1. **先用大白话对齐验收标准**
   在 AI 对话里输入 `/featctl <任务编号>` 和你的想法。AI 不会立刻改代码，而是先写一份很短的需求与验收清单（写明想要什么结果、哪些底线不能破、这次不做哪些事、打算怎么验证；如果涉及页面，还会先给你看一份界面草图）。**只有你明确说「可以」，它才开始写代码。**
2. **从最新代码干净开工**
   你确认后，AI 会自动同步最新主分支，并在独立的工作目录里写代码和补测试，不会弄乱你当前手头的改动。
3. **换一个「局外人」独立挑刺**
   代码写完后，featctl 会把最终改动和验收清单交给一个**全新的独立审查者**。它看不到写代码时的聊天记录，也不听 AI 的自我辩解，专门按需求找漏洞和边界问题。如果被打回修改，下一轮只复查新改的部分，省时间也省 Token。
4. **自动体检，发出带证据的 Draft PR**
   发 PR 前会自动跑你项目的测试，并提前检查有没有合并冲突、数据库迁移有没有重号。一切通过后只创建一个 **Draft PR（草稿）**，把每条需求的验证情况、页面截图和审查结论整理好。**它永远不会偷偷帮你合并。**

## 3 分钟上手

### 1. 安装并初始化项目（只需做一次）

需要 macOS 或 Linux、Python 3.12+ 和 Git（建议 2.38+）。如果需要自动发远程 PR，本机登录好 `gh`（GitHub）或 `glab`（GitLab）即可。

```bash
uv tool install git+https://github.com/xiudongy/featctl.git
cd /path/to/your/project
featctl init --runtime codex --forge github
```

- `--runtime` 换成你正在用的工具：`claude`、`codex` 或 `antigravity`。
- 想先在本地试用、不连 GitHub/GitLab？把 `--forge github` 换成 `--forge local`。

### 2. 告诉 featctl 怎么跑你的测试

打开项目根目录生成的 `.featctl.toml`，填上你平时跑测试的命令，然后提交初始化文件：

```toml
[verification]
l1_command = "pytest"   # 或者 "npm test"、"go test ./..." 等
```

*（暂时不配测试命令也能用；遇到中大型改动时，featctl 会在结果里明确提醒你「还没配置自动化测试」。）*

### 3. 在 AI 对话里直接开始

就像平时提需求一样，在对话里告诉 AI：

> `/featctl EXPORT-7 让导出任务超时重启后能安全重试，且接收方不会重复收到同一条数据`

AI 会先在 `.featctl/EXPORT-7/outcome.md` 里写一份简短的验收清单给你确认：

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

你看一遍，有偏差就让它改；觉得没问题就回复「可以，开始做」。后面的实现、测试、独立审查和发 Draft PR，AI 会按流程自动完成。

## 日常最省心的几个细节

- **先对齐再动工**：大改动必须先经过你确认验收标准，避免写完大返工。
- **杜绝「自己夸自己」**：审查者独立于写代码的上下文；只要审查提出问题未解决，就无法发布 PR。
- **提前避开合并坑**：默认从最新远端主干拉分支；发 PR 前提前检测合并冲突和数据库迁移编号重号。
- **PR 一目了然**：自动附上每条需求的验证覆盖情况、缺少测试的提醒和审查结论，审 PR 更快。
- **合并权永远在你手里**：硬性禁止自动合并，只发 Draft PR 供你和团队把关。

## 常见问题

**我需要自己记那些 `featctl` 命令吗？**
不需要。你在项目里执行一次 `featctl init` 之后，平时只需要在 AI 对话里用 `/featctl ...` 沟通即可，底层命令全由 AI 自动调用。

**以后怎么升级？**
运行 `uv tool install --force git+https://github.com/xiudongy/featctl.git` 升级工具，然后在项目目录再跑一次 `featctl init --runtime <你的工具>` 刷新 Skill 即可。不加 `--force` 不会覆盖你已经配置好的 `.featctl.toml`。

**能不能强制要求「独立审查必须通过」才能发 PR？**
默认情况下，只要审查打回（提出修改意见）就会阻止发布。如果你想更严格，要求每次发 Draft PR 前必须拿到审查通过，可以在 `.featctl.toml` 的 `[checker]` 下把 `enforce = true` 打开。

**从 v0.4 升级会不兼容吗？**
原来的 `.featctl.toml` 和进行中的审批都能沿用，只需重新生成旧任务的验收包（bundle）即可。

## 想看技术细节或参与开发？

- 完整 CLI 命令、门禁规则与架构说明见[技术设计](docs/TECH-DESIGN.zh-CN.md)和[验证方法指南](featctl/skill/references/verification.md)。
- 本地运行测试：`python3 -m unittest discover -s tests -v`。
- 代码规范与贡献说明见 [Contributing](CONTRIBUTING.md)。

[MIT License](LICENSE)
