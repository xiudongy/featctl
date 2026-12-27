# featctl v2 技术设计规范（Outcome & Preview-First）

> 面向 AI-Native 研发团队的极薄 Feature Delivery Harness：以 **Outcome 与可体验原型前置、风险分级自治、仓库级持久化验证复利、上线后学习闭环** 为核心，彻底告别重型本地状态机与瀑布流契约官僚主义。

## 1. 六条第一性原理

修缺陷（`fixctl`）天然存在确定的真理基线：Base 上复现失败（`exit 1`），Fix 上通过（`exit 0`）。而做 Feature 不存在预先失败的探针，真实边界是在构建与体验过程中逐步浮现的。

`featctl v2` 摒弃重型前置 JSON 瀑布流契约与一次性临时脚本，围绕六条原则设计：

1. **Start with Outcomes, Not Tasks**：前置用 1 页 `outcome.md` 对齐可观测业务结果（Outcome）、不可违背红线（Invariants）与 Non-Goals。
2. **Make Experimentation Cheap**：尽早拉起 **Ephemeral Live Preview** 让人类直接体验拍板，把试错成本降到最低。
3. **Verification Determines Autonomy**：按变更触碰的资产与可逆性自动路由至 `tier_1`、`tier_2`、`tier_3`，硬性防降级。
4. **Human Ownership, Agent Autonomy**：人类负责原型拍板、定义红线、高风险签发与上线授权，Agent 自治完成编码、验证与证据汇聚。
5. **Make Knowledge an Organizational Asset**：契约测试、业务不变量与属性测试全部沉淀在主代码库与 Continuous Integration，而非用完即扔的 `.featctl/` 临时脚本。
6. **Build the Factory While Delivering the Product**：打通 `Outcome → Preview → Verify → Ship → Monitor → Learn`，让每次线上经验回流为仓库永久护栏。

## 2. 极薄四命令界面

所有命令必须从仓库主 checkout 目录执行（禁止在 `.featctl/` 内部执行）：

| 命令 | 核心职责 |
| :--- | :--- |
| `featctl init` | 生成 `.featctl.toml`、忽略 `.featctl/`，并按需安装面向 `claude` / `codex` / `antigravity` 的 `/featctl` Skill Pack |
| `featctl preview <id>` | 生成/校验 `.featctl/<id>/outcome.md`，执行 `[preview] up_command` 或登记预览地址，并记录人类体验拍板（`--approve`） |
| `featctl bundle <id>` | 计算有效风险等级（防降级），执行 L1–L4 验证漏斗，校验变异测试击杀率与独立 Product Checker 签章，输出 `.featctl/<id>/evidence-bundle.json` |
| `featctl ship <id>` | 校验 `evidence-bundle.json` 严格匹配当前 `HEAD`，核验全部风险门禁与确定性隐私扫描，确定性渲染一页式决策视图并调用 `ForgeAdapter` 发布 Draft Pull Request |

## 3. 三档风险分级自治

| 风险等级 | 典型变更 | 强制放行门禁 |
| :--- | :--- | :--- |
| **Tier 1 (`tier_1`)** | 可逆 Two-Way Door 增量 UI 或带关闭态 Feature Flag 的独立功能 | 所有已配置的 L1–L4 验证层通过 |
| **Tier 2 (`tier_2`)** | 跨模块、Database Schema 迁移或 Application Programming Interface 契约变更 | L1–L4 全绿 + 人类 Live Preview `--approve` + 独立 Product Checker `--checker-approve`（与 Builder 不同身份）+ 变异测试击杀率门禁 |
| **Tier 3 (`tier_3`)** | 核心账务/权限/安全红线或不可逆数据迁移（One-Way Door） | 满足 Tier 2 全部门禁 + L2 业务不变量/属性测试必须已配置且实测通过 |

任何新 Commit 都会自动使既有 `evidence-bundle.json` 与 Product Checker 批准失效。

## 4. 仓库级四层验证漏斗与可插拔 Forge

1. **L1 静态与契约护栏**：强类型检查、Lint、接口向后兼容与 Database Migration 可逆性校验。
2. **L2 业务不变量与属性测试**：围绕共享业务 Ontology 的幂等、守恒、权限矩阵与状态机属性测试。
3. **L3 真实环境 E2E 与变异测试门禁**：核心主干 E2E 实测，以及增量变异测试击杀率校验（`mutation_kill_rate >= mutation_min_kill_rate`）。
4. **L4 远端防篡改与确定性脱敏**：核验受保护不变量目录未被 Builder 擅自放宽，并通过确定性 Privacy Scanner 阻断密钥与 `.env` 明文外泄。

所有远端托管交互通过 4 方法 `ForgeAdapter` Protocol 解耦，内置 `GitHubAdapter`、`GitLabAdapter` 与 `LocalOfflineAdapter`，硬性锁定 `forge.auto_merge = "off"`。
