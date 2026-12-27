# featctl

[English README](README.md) · [技术设计规范 (ZH)](docs/TECH-DESIGN.zh-CN.md) · [Technical Design (EN)](docs/TECH-DESIGN.md)

面向 AI Coding Agent（**Claude Code**、**Codex**、**Antigravity**）的 **Outcome & Preview-First**、风险分级自治的 Feature Delivery Harness 与 `/featctl` Skill Pack。

零第三方运行时依赖，纯 Python 3.12+ 标准库实现。

## 为什么需要 featctl？

修 Bug 和做 Feature 是两种截然不同的工程问题：修 Bug 天然存在确定的真理基线（Base 复现失败、Fix 通过），而做 Feature 没有现成的失败探针——大量真实边界是在构建与体验过程中才浮现的。

`featctl` 拒绝“写代码前锁死 50 行瀑布流 JSON 契约”和“用完即扔的临时探针脚本”，转而围绕四条原则构建极薄 Harness：

1. **Outcome & Preview First**：先用 1 页 `outcome.md` 对齐业务结果（Outcome）、带编号的不可违背红线（`[INV-01]` Invariants）与 Non-Goals，支持一键拉起隔离 Git worktree 与带自动冒烟校验、Feature Flag 注入的 **Ephemeral Live Preview**。
2. **Verification Determines Autonomy**：自动扫描已提交、暂存、未暂存与未跟踪的新增文件，按路径与可逆性划分 **Tier 1（Two-Way Door）**、**Tier 2（跨模块 / Schema / API）** 与 **Tier 3（One-Way Door / 核心账务 / 权限）**，硬性禁止降级，并支持 `--explain` 透明诊断。
3. **仓库级持久化验证复利**：直接驱动主代码库里的 L1–L4 验证漏斗，支持本地环境变量感知（本地 `skipped_env`、CI 严格 `fail`）、按变更路径路由局部 L2（`--scoped`），以及自动扫描测试文件生成的 **Invariant-to-Test 覆盖矩阵**。
4. **一页式决策视图 + 仓库知识复利**：汇聚为标准化 `evidence-bundle.json` 与 Draft Pull Request 决策视图（硬编码 `auto_merge = "off"`，永不自动合并），并通过 `featctl learn` 沉淀脱敏后的仓库经验。

## 快速开始

环境要求：macOS 或 Linux，Python 3.12+，Git，Bash（GitHub 发布需已认证的 `gh`，GitLab 需 `glab`，本地离线演练可使用 `--forge local`）。

```bash
# 推荐：使用 uv 隔离全局安装（无需先 git clone）
uv tool install git+https://github.com/xiudongy/featctl.git

# 升级到最新版本
uv tool upgrade featctl

# 或零安装直接体验
uvx --from git+https://github.com/xiudongy/featctl.git featctl init --runtime codex

# 备选：使用 pipx 安装
pipx install git+https://github.com/xiudongy/featctl.git
```

在目标项目根目录初始化：

```bash
cd /path/to/your/project
featctl init --runtime codex --forge github   # runtime 可选 claude | codex | antigravity
```

## 六条核心命令

| 命令 | 职责 |
| :--- | :--- |
| `featctl init` | 生成 `.featctl.toml`、将 `.featctl/` 加入 `.gitignore`，并按需安装 `/featctl` Skill Pack |
| `featctl new <id>` | 一键脚手架 `.featctl/<id>/outcome.md`（支持 `--tier`、`--flag`、`--title`），可选创建隔离 Git worktree（`--worktree`），并自动展示 `.featctl/memory.md` 历史经验 |
| `featctl preview <id>` | 校验 `outcome.md`，自动注入 Feature Flag 环境变量并执行 `smoke_command` 实时冒烟验证，记录人类体验拍板（`--approve`） |
| `featctl bundle <id>` | 计算有效风险等级（`--explain` 输出命中路径与规则），运行环境感知 / `--scoped` L1–L4 漏斗，生成 `INV-XX` 覆盖矩阵与 `evidence-bundle.json` |
| `featctl ship <id>` | 校验 `HEAD` 与证据匹配、核验风险门禁、冒烟结果与确定性隐私扫描，创建或更新 Draft Pull Request（支持 `--dry-run` 预览） |
| `featctl learn [id]` | 将经隐私扫描、自动去重的仓库踩坑经验沉淀到 `.featctl/memory.md`（支持 `--note`、`--category`、`--list`），后续 `featctl new` 自动召回 |

## v0.3.0 核心升级

- **Worktree 隔离 + 未跟踪文件感知**：`featctl new <id> --worktree` 直接拉起隔离工作树避免脏分支污染；风险分类器同时覆盖已提交、暂存、未暂存和未跟踪的新增文件（自动排除 `.featctl/`），杜绝未提交新文件漏判为 `tier_1`。
- **可执行 Live Preview 与 Feature Flag 注入**：支持在 `.featctl.toml` 配置 `preview.smoke_command` 与 `preview.env`（或命令行 `--smoke-command` / `--env KEY=VAL`），自动注入 `outcome.md` 声明的 Feature Flag 与 `FEATCTL_PREVIEW_URL`。
- **可执行不变量矩阵（Invariant-to-Test Matrix）**：`outcome.md` 支持 `[INV-01]` 编号（未手写时自动分配），`featctl bundle` 自动扫描变更测试文件中的 `INV-XX` 覆盖情况并输出到 PR 决策视图。
- **环境感知验证与局部 L2 路由**：支持 `l1_requires_env` / `l2_requires_env` / `l3_requires_env`，本地缺云端凭证时标记 `skipped_env` 而 CI（`CI=true`）严格失败；配置 `[verification.scoped_test_map]` 后可用 `featctl bundle --scoped` 快速迭代（Tier 3 发布前仍强制要求全量 L2）。
- **零摩擦脚手架与透明诊断**：`featctl bundle --explain` 清晰解释风险分级来源，`outcome.md` 解析兼容带序号标题（如 `## 1. Outcome`）。
- **仓库级知识复利闭环**：`featctl learn` 自动拦截疑似密钥并去重写入 `.featctl/memory.md`，下次开启新 Feature 自动提示避坑。

## 运行测试

零依赖直接运行完整单元测试套件：

```bash
python3 -m unittest discover -s tests -v
```

## 许可证

MIT License，详见 [LICENSE](LICENSE)。
