# featctl

[English README](README.md) · [技术设计规范 (ZH)](docs/TECH-DESIGN.zh-CN.md) · [Technical Design (EN)](docs/TECH-DESIGN.md)

面向 AI Coding Agent（**Claude Code**、**Codex**、**Antigravity**）的 **Outcome & Preview-First**、风险分级自治的 Feature Delivery Harness 与 `/featctl` Skill Pack。

零第三方运行时依赖，纯 Python 3.12+ 标准库实现。

## 为什么需要 featctl？

修 Bug 和做 Feature 是两种截然不同的工程问题：修 Bug 天然存在确定的真理基线（Base 复现失败、Fix 通过），而做 Feature 没有现成的失败探针——大量真实边界是在构建与体验过程中才浮现的。

`featctl` 拒绝“写代码前锁死 50 行瀑布流 JSON 契约”和“用完即扔的临时探针脚本”，转而围绕四条原则构建极薄 Harness：

1. **Outcome & Preview First**：先用 1 页 `outcome.md` 对齐业务结果（Outcome）、不可违背红线（Invariants）与 Non-Goals，尽早拉起 **Ephemeral Live Preview** 让人类体验拍板。
2. **Verification Determines Autonomy**：按变更触碰的路径与可逆性自动划分 **Tier 1（Two-Way Door）**、**Tier 2（跨模块 / Schema / API）** 与 **Tier 3（One-Way Door / 核心账务 / 权限）**，并硬性禁止降级。
3. **仓库级持久化验证复利**：直接驱动主代码库里的 L1（静态与契约）、L2（业务不变量与属性测试）、L3（E2E 与变异测试击杀率门禁）和 L4（Continuous Integration 防篡改与角色隔离）。
4. **一页式决策视图与安全底线**：将全部实测结果汇聚为标准化 `evidence-bundle.json`，确定性渲染 Draft Pull Request 决策摘要；硬编码 `auto_merge = "off"`，永不自动合并。

## 快速开始

环境要求：macOS 或 Linux，Python 3.12+，Git，Bash（GitHub 发布需已认证的 `gh`，GitLab 需 `glab`，本地离线演练可使用 `--forge local`）。

```bash
# 推荐：使用 uv 隔离全局安装（无需先 git clone）
uv tool install git+https://github.com/xiudongy/featctl.git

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

## 四条核心命令

| 命令 | 职责 |
| :--- | :--- |
| `featctl init` | 生成 `.featctl.toml`、将 `.featctl/` 加入 `.gitignore`，并按需安装 `/featctl` Skill Pack |
| `featctl preview <id>` | 生成/校验 `.featctl/<id>/outcome.md`，拉起或登记 Ephemeral Live Preview，记录人类体验拍板（`--approve`） |
| `featctl bundle <id>` | 计算有效风险等级，执行 L1–L4 验证漏斗、校验变异测试击杀率与角色隔离，产出 `evidence-bundle.json` |
| `featctl ship <id>` | 校验 `HEAD` 与证据匹配、核验风险门禁与确定性隐私扫描，创建或更新 Draft Pull Request（支持 `--dry-run` 预览） |

## 运行测试

零依赖直接运行完整单元测试套件：

```bash
python3 -m unittest discover -s tests -v
```

## 许可证

MIT License，详见 [LICENSE](LICENSE)。
