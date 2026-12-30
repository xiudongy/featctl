# featctl v0.5 设计方案

> **Define success. Design verification. Build autonomously. Ship with evidence.**

本文记录从 v0.4.0 演进到 v0.5 的设计决策。已实现的命令和交付规则见[技术说明](TECH-DESIGN.zh-CN.md)。

**写第一行生产代码之前，Agent 应该能说清楚，哪种错误最值得防，做什么实验能暴露它，用什么独立事实判断结果。** 如果答案是「现在看不到」，先调整设计，让这个结果可观测。

人看一份简短的交付承诺。Agent 在同一份 `outcome.md` 里写下成功条件和验证办法，完成实现，交付证据。CLI 沿用六条命令、Python 标准库和现有的三个核心文件。没有新的审批阶段、常驻服务或工作流数据库。

## 1. 谁做什么

**Skill 是写给 Agent 的工作指令。** 安装 Skill 只会提供文本。读代码、提问、设计实验、操作浏览器、调用 CLI、解释结果的执行者都是 Agent。仓库提供真正能运行的测试和 CI。

| 参与者 | 负责的决定或动作 | 边界 |
| --- | --- | --- |
| 人 | 确认用户可见结果、业务红线、范围和重要的验证限制 | 通常一次自然语言确认，无需挑测试框架、操作 CLI 或逐项签字 |
| Skill 作者 | 在 `SKILL.md` 写主流程，在角色文件写行动指令，在 references 放选择方法和例子 | 文本不能保证角色隔离、测试通过或审批真实 |
| Agent | 按 Skill 查仓库、推导失效场景、设计 Oracle、实现、运行验证、解释证据和剩余风险 | 不替人批准，不把没跑的测试写成通过 |
| 仓库 / CI | 提供 fixture、runner、真实环境、报告、持续执行的质量规则和 merge policy | 业务阈值、技术栈和环境细节留在项目里 |
| CLI | 记录批准版本，执行配置好的命令，记录事实，检查证据版本，生成 Draft PR | 不推断业务语义，不选验证方法，不调度 Agent，不决定是否 merge |

**代码准入原则**　同一份输入在不同语言、项目和 Agent 上有唯一可计算答案，且重复实现容易出错，才值得放进 CLI。例如比较 Git SHA。需要理解需求的判断写进 Skill，例如一笔操作应该按哪个业务键计数。需要理解框架的逻辑留在仓库，例如怎样判断参数化测试实际执行了几条。

### 建议写进 SKILL.md 的主指令

下面这段可以直接交给 Agent。四步是同一个 Agent 的默认工作顺序，切换角色文件不要求启动新进程。

> 1. 用 `featctl new` 开始。读 `roles/designer.md`，找一条最接近的现有业务路径和它的测试。写清用户能观察到的变化，以及什么行为必须保持。
> 2. 在写生产代码前，举出一种能骗过普通测试的错误实现。写下如何触发它、用什么事实识别它。已有测试足够就引用它。选不准方法时再读 `references/verification.md`。把重要取舍和验证限制一起交给人确认。收到明确同意后，才执行 `featctl preview <id> --stage design --approve`。
> 3. 读 `roles/builder.md`，实现并运行计划。对照实际 diff 检查遗漏。发现高风险或证据存疑时读 `roles/checker.md`。修正偏差后重跑受影响的用例。
> 4. 在最终提交上运行 `featctl bundle <id>`，再用 `featctl ship <id> --dry-run` 核对 PR 内容。逐条说明观察到了什么、证据在哪、还有什么未知。按任务授权发布 Draft。等待 CI 的场景标明 pending，拿到结果后再更新结论。

## 2. 四步交付

### Define success

`designer.md` 指挥 Agent 先读最接近的现有实现、测试、项目约定和 CI，再写一个可观察的 Outcome、关键 Invariants 和 Non-Goals。先找可复用的验收依据，尤其是已有业务样例和既有客户配置。只就会改变用户行为、数据后果或交付边界的歧义提问。

设计深度与 Surface 分开判断，允许组合。小改动用几行文字。需要讨论交互取舍时提供可点击 Mock 或现有页面的可复现预览。API、状态机、迁移按需给示例、状态表或 Schema Diff。跨端 Feature 共用一份 Outcome。无需把这些选择做成 CLI 的 Track 枚举。

### Design verification

Agent 为每条关键承诺构造一个**能区分正确实现与可信错误实现**的场景。按下列顺序思考，简单场景可写成一句话。

1. **Failure mode**　最可能出现什么「看起来成功」的错误？例如页面提示取消成功，但重放消息仍然写入。
2. **Scenario**　用哪个入口、输入、先后顺序或故障触发它？主动覆盖最危险的边界。
3. **Oracle**　对照什么独立事实？优先采用确认过的样例、守恒关系、真实提交记录、接收端事件。避免复制生产公式计算期望值。
4. **Method 与环境**　选择能观察到这个错误的最小验证组合。明确哪些边界必须真实，哪些可控，在哪里执行。
5. **Readiness**　查现有命令、fixture、服务和 CI job。对有疑问的依赖做最小探测。缺少观测点就把它设计进去。只有 CI 能跑就提前写明。没有任何可行途径时，把影响和备选方案告诉人。

Readiness 是 Agent 的准备工作。无需新增 `doctor` 命令、能力注册表或全绿检查。已有可靠测试可以直接引用。能先写失败样例时先写，新增 Feature 不要求在 base 上复现一个尚不存在的行为。

**每个业务版本只做一次设计确认**，覆盖目标、重要边界、验证办法和已知盲区。Agent 用业务语言概括，等人明确同意后记录。增补用例、修实现、换等价 runner 或重跑验证均无需再问。若放宽承诺、改业务结果或把承诺的真实边界换成 Mock，Agent 只呈现变化及后果，确认新版本后继续。没有需求变化时不再组织一次验收审批。

### Build autonomously

`builder.md` 指挥 Agent 按失败场景实现最小改动，把长期有用的测试和反例放进仓库。迭代时跑相关测试，交付前用最终提交运行计划中的检查。Agent 对照计划逐条读断言、收集结果。发现无效断言就修测试，发现实现偏差就修实现，不能通过删掉场景、放宽 Oracle 或降低 Tier 获得通过。

出现高危并发、关键保护规则被修改、明显越界或 Oracle 存疑时，按 `checker.md` 做针对性复核。运行环境支持且允许时，由 Agent 请求独立上下文检查已批准承诺、实际 diff 和原始证据，重点回答「哪个错误实现仍可能通过？」。缺少独立上下文就明确标注自查或未独立复核。不同 actor 字符串不足以证明独立性。没有通用的 checker 签字门禁。

### Ship with evidence

Agent 对照批准的 Verification Plan 汇总实际跑过的场景、可复核结果和缺口。CLI 将确定性结果放入 Decision View，保留 Draft 和 `auto_merge = "off"`。仓库 CI 执行 merge 所需的检查。

**可创建 Draft 与验收完成是两个判断。** 需要 PR 才能触发的 CI 可以 pending。Agent 跟进同一提交的结果，更新 Draft 或在 CI 中给出可访问的报告。只要关键承诺仍有失败、未执行或无法判断的场景，Agent 就不能宣布验收完成。CLI 不自动监控 CI，也不根据一段自然语言生成「全部验收通过」。

## 3. Verification Catalog

这张表供 Agent 选择方法。编号沿用讨论中的 L1–L7，和 v0.4 配置里的 L1–L4 含义不同。**没有七层流水线。** Unit、Integration、E2E 决定观测范围，Mutation、Property、Differential 可以叠加。TLA+ 用于特定模型，工程治理跟随仓库常规检查。

| 方法 | 何时值得用 | 设计与证据要点 |
| --- | --- | --- |
| L1 · Unit + Mutation | 局部计算、阈值、精度、权限分支 | 覆盖小于、等于、大于，按需覆盖 ±0.005、Scale、缺失、null、0、异常。高危规则看存活 mutant 及其影响 |
| L2 · Integration | 正确性依赖持久化、事务、缓存或外部协议 | 真实 MySQL / Redis，独立连接检查 Commit 与 Rollback，检查 Stored Values，按冷暖缓存比较 1 与 N 的查询预算 |
| L3 · End-to-End | 失败只会在真实入口、跨层连接或用户旅程暴露 | Submit、Retry、Reload、Cancel，结合用户可见结果、接收端基数、负向副作用和关键状态截图 |
| L4 · Property | 输入空间大，有稳定的守恒、幂等或单调性质 | 明确适用前提、分区和 Generator，保留 Seed、轮数和最小反例，Shrink 后写入回归库 |
| L5 · Differential | 重构、迁移、多客户行为保持 | 独立进程、基线和候选源码指纹、同一份 customer_matrix，比较 Status、Trace、写入与 Sink。预先列明允许差异，旧行为也可能有错 |
| L6 · TLA+ | 高危并发交错，普通场景难以覆盖 | 选定有限模型，列明原子操作、环境假设和状态界限，记录检查性质。把反例序列回放到真实实现，模型结论只覆盖模型 |
| L7 · Quality & TS | 仓库持续执行的工程约束 | Runtime Schema、Unsafe 断言增量、同路径复杂度、npm / 镜像扫描，复用已有 CI |

例如某仓库可以给高危规则设 Mutation ≥85%，把 Property 预算分为 PR 50 轮和 Nightly 5,000 轮，只维护四个高危并发模型。这些是仓库策略。featctl 不内置百分比、轮数、数据库规模或模型数，也不要求对未选的方法逐条填写 N/A。

## 4. 两个完整的设计例子

### A. 列表空态文案

下列内容就是完整的 `outcome.md`。已有浏览器用例覆盖两种状态，无需另外制作 Mock。

```markdown
# EMPTY-7: 区分空列表与筛选无结果

## Outcome
- 有筛选条件且没有结果时，提示用户清除筛选。

## Invariants
- [INV-01] 未筛选的空列表保留原来的新建提示。

## Non-Goals
- 不改筛选逻辑或 API。

## Verification
- [INV-01] 用现有列表 E2E 打开同一空列表，先不筛选再加筛选。前者显示新建提示，后者显示清除筛选，两个提示不能同时出现。
```

Agent 展示两句文案和上述验收办法，获得确认后改代码和现有用例。Decision View 引用这两个场景的结果。若已有 UI 测试报告含状态截图，直接复用。无需补 Property、独立 checker 或另一轮 Live Approval。

### B. 异步导出支持 Retry 与 Cancel

用户希望超时后可重试，取消成功后不能再交付文件。**进入不可撤销的交付阶段后，Cancel 还能否返回成功？** 这个决定会影响状态机设计。假设人选择此时返回「已开始交付」，且相同业务请求只允许接收端接受一次。下表是供人阅读的视图，实际在 `## Verification` 中每个场景写一条列表项。

| 承诺 | 可信的错误实现 | 计划与 Oracle | 执行位置 |
| --- | --- | --- | --- |
| INV-01 重试不会重复交付 | 接收端已接受，响应丢失，worker 重启后再次发送 | Integration，真实 DB 与可控接收端。首次接受后丢弃响应，重启并重放。按业务键检查最终成功、接受记录恰好 1 条，允许多次尝试 | Local |
| INV-02 Cancel 成功后零交付 | 只改 UI 状态，旧消息仍能发送 | Integration，用同步点让 Cancel 先提交，再释放 worker 并重放。队列处理完毕后检查持久状态为 cancelled、接收端请求数为 0 | Local |
| INV-02 交付权已被取得时不能假报取消 | 并发更新覆盖 processing 状态 | 反向控制先后顺序，先取得交付权，再 Cancel。检查取消被拒绝且状态未回退。Property 生成额外重试序列，失败保留 Seed | PR CI |
| INV-03 Reload 展示真实终态 | 前端只更新内存 | E2E 从真实入口操作，用新会话 Reload，分别核对成功和取消两条路径与持久状态 | PR CI |

上述验证需要稳定的业务键、可观测的接收记录和可控制的并发同步点。若接收端没有幂等能力或查询接口，丢失响应后的实际结果可能无法确认。Agent 要在编码前指出这个限制，与人确认可保证的语义。本地数据库只有一条记录，无法证明接收端只接受了一次。

如果同类竞态已有 TLA+ 模型，Agent 可复用它探索额外交错，把反例加入 Integration。只为这个 Feature 引入新工具链需要有明确的风险收益。

示例 Decision View，假设本地验证已跑完，PR 刚创建。

| 承诺 | 当前证据 | 仍需确认 |
| --- | --- | --- |
| INV-01 | 重放后 2 次尝试、1 次接受，最终成功 | 使用可控接收端，真实供应商行为未覆盖 |
| INV-02 | Cancel 先提交，消息处理完毕后 0 次请求 | 反向交错与 Property 等待 CI |
| INV-03 | 等待 CI | Reload 两个终态 |

**交付状态为 Draft，验收未完成。** 实际 PR 同时展示验证的 commit、可访问的 run / artifact 链接及必要的复现方式。

## 5. CLI 最小改动

### 复用三个文件

| 文件 | v0.5 增量 | 明确省掉的工作 |
| --- | --- | --- |
| `outcome.md` | 增加 `## Verification`，沿用现有列表解析。自然语言写场景和 Oracle，可引用多个 INV | 不解析 Markdown 表格、命令、方法名称或审批话术。无单独的 plan.json |
| `preview.json` | 在已有 `design` 下记录批准时的 `outcome.md` SHA-256 和可选 Mock 的路径与 SHA-256，沿用 revision 与 approved_by | 不把动态 URL 当成不可变的设计快照。影响验收的关键决策写回正文 |
| `evidence-bundle.json` | 保留 base/head、风险、命令结果、证据清单。补充批准摘要、配置指纹、运行前后工作区状态、可选结构化结果和 Agent 的验收说明 | 不另存工作流状态，不收录整份日志，不引入统一测试框架 |

批准后保持 `outcome.md` 不动，技术执行笔记和实测值放在 bundle。对全文做摘要，纯排版改动也会触发差异。Agent 可以恢复已批准文本，避免为排版重新审批。需要人审阅的额外业务约束写进正文，Mock 可选。v0.5 不追踪任意外部文档依赖。

### 六条命令保持原有分工

| 命令 | 设计变化 |
| --- | --- |
| `init` | 安装 Skill 时一起复制 references。保留现有 TOML 和 runtime 支持 |
| `new` | 给模板多加一段 Verification 提示，不增加选 Track 的参数 |
| `preview --stage design` | 支持只用 `outcome.md`，提供 Mock 时一并记录。审批后允许新增实现 commit。`--stage live` 继续负责运行体验和 smoke |
| `bundle` | 继续运行仓库命令。记录输入版本、执行结果与证据。可选 `--summary` 接收 Agent 撰写的简短验收说明，单独标注来源 |
| `ship` | 复查版本与引用文件，运行现有隐私检查，渲染并发布或更新 Draft。保留 `--dry-run` |
| `learn` | 不扩展。适合长期保留的反例优先提交为仓库测试 |

**不要给每种测试方法加一个命令或配置段。** v0.5 保留 `l1_command`、`l2_command`、`l3_e2e_command` 和现有 scoped 路由。仓库脚本可以组合多个工具，Agent 也可以直接运行专项检查，把可复核的报告引用放进说明。只有 CLI 亲自调用的命令才标记为本次本地执行。无需为采用 v0.5 重写已有 CI。

### 一条可选的结构化结果约定

复用 `run_shell_layer` 读取 stdout 最后一行 JSON 的能力。下面是仓库 runner 可选输出的一行。

```json
{"checks":[{"inv":"INV-01","case":"retry_after_lost_ack","status":"pass","observed":"attempts=2, accepted=1","artifact":"artifacts/retry.json"}]}
```

- 命令退出码、超时、执行时长和环境缺失由 CLI 记录。runner 数据放在独立字段，不能覆盖 CLI 的 `status`、`exit_code` 或 `scoped`。仓库脚本对必须通过的检查负责返回非零退出码。
- 没有 JSON 时仍能运行，只展示命令级结果。有 `checks` 时按 INV 展示 case 级结果。多条 case 分列，单条 pass 不代表整条 INV 已满足。未知、跳过、xfail 和格式错误都不能算 pass。报告中的 fail 与退出码 0 冲突时显式标红，不能展示为全绿。
- 测试源码出现 INV 仅表示 referenced。允许复用没有改动的已有测试。Agent 对照 Oracle 确认断言有意义，CLI 不从日志字符串推断正确性。无需 100% 的源码标签覆盖门槛。
- UI case 可附状态名、实际断言结果及截图引用。用例负责判断预期的 5xx 与意外错误。空文件不计证据，单张截图不等于状态断言成功。CLI 只记录批准范围内的证据目录中的普通文件及其摘要，拒绝路径越界与符号链接。
- 远端链接由仓库 CI 或已有 artifact 服务提供。本地引用标记为本地，给出可复现命令。Agent 在发布前检查链接访问范围、截图和业务数据。CLI 继续扫描发出的文本，不上传原始截图、密钥、带敏感参数的 URL 或完整日志。

### 哪些情况阻止发 Draft

把现有 `ready_to_ship` 的语义限定为「允许发布这份 Draft」。不新增一个声称已经证明业务正确的布尔值。

| 情况 | 处理 |
| --- | --- |
| 当前实现与批准内容一致，只有 PR CI 尚未运行 | 可以发 Draft，列出 pending 的 job 和受影响的承诺。不要用它替代仓库已有的本地必跑项 |
| 没有独立 checker、没有适用的 Mock、源码没有 INV 标签、未采用某个 Catalog 方法 | 本身不阻止发 Draft。影响可信度的缺口写进 Decision View |
| 现有强制验证失败、必需审批缺失、批准内容改变、证据过期、隐私扫描命中 | 保留 bundle 和原因，停止发布。修复对应问题后重试 |
| 计划里关键场景尚无证据，但它并非仓库现有的发布前硬检查 | 不新增 CLI 拦截。Agent 标明缺口、负责人或执行位置并继续补证，不能宣称验收完成 |

**兼容与取舍**

- Skill 工作流保留一次明确的 Design Approval。CLI 维持 v0.4 的适用范围，Tier 2/3 或启用了 design 时需要批准，Tier 1 直接调用 CLI 不新增强制审批。新 design 只有匹配当前摘要的设计批准有效，Live Approval 不能代替。旧的未冻结记录明确标为 legacy，已在途的 v0.4 Feature 沿用旧审批规则，下一次设计批准时升级。
- 保留原有风险防降级、Tier 3 全量 L2、实际执行失败、已配置的 smoke / mutation 规则和隐私保护。L4 protected paths 继续提示复核。Catalog 不改变已有层号或自动增加门禁。
- `require_visual_evidence = "auto"` 依据 `ui_paths` 命中或 UI Mock，移除「存在 design 就要截图」的耦合。保留 `always` 和 `off`。已有仓库要求截图时，复用实际运行的截图即可。纯后端批准不再触发视觉要求。例 B 若同时改动 UI 且触发本地截图要求，发 Draft 前先采集本地关键状态，完整旅程仍由 PR CI 执行。
- 新旧 bundle 不能混报。旧 bundle 缺少运行快照时重新执行 `bundle`，无需仅为升级重做设计。无需迁移 `.featctl.toml`。

### 证据时效性

开发时允许 dirty worktree 和 `--scoped` 快速反馈。最终交付沿用同一个 `bundle` 命令，不新增「finalize」步骤。

1. `bundle` 在运行前后检查 HEAD 和工作区。存在 staged、unstaged 或未忽略的 untracked 源文件，或者运行中 HEAD 改变，结果只用于本地反馈。排除 `.featctl/`，项目生成物使用已有 ignore 约定。`--committed-only` 只改变选取 diff 的范围，测试仍会读工作区。
2. 记录 feature ID、目标 base ref、merge-base SHA、HEAD、批准摘要、配置摘要和所引用的本地证据摘要。与风险分类共用 `base...HEAD` 的比较范围。只有 base 分支向前移动且 merge-base 不变时，无需重跑与合并结果无关的本地测试。合并结果由 CI 验证。
3. `ship` 重新检查这些输入及当前工作区。远端 Draft 核对目标分支与已推送的 HEAD，本地 forge 无需网络。摘要不符时指出具体变化，重采失效证据或重新 bundle。对同一份结果使用同一处发布条件判断，不仅仅读取缓存的 `ready_to_ship`。
4. 本地 SHA-256 能发现内容变化，无法证明外部截图的采集时刻或 Agent 身份。旧目录中的文件不能自动成为本次运行的 case 证据。要声明可追溯到本次执行，需由本次 runner 输出关联结果或提供同一 commit 的 CI run。Agent 手动采集的材料按来源标注。

## 6. 实现顺序与验收

| 顺序 | 改动范围 | 交付前用什么判断 |
| --- | --- | --- |
| 1. 先验证 Skill | [主流程](../featctl/skill/SKILL.md)、[designer](../featctl/skill/roles/designer.md)、[builder](../featctl/skill/roles/builder.md)、[checker](../featctl/skill/roles/checker.md) 和按需加载的 Catalog | 用上面两例走查。Agent 在编码前说出错误实现、Oracle 与观测点。小改动无需回答七类问题，高危改动能发现外部条件不足 |
| 2. 减少设计摩擦 | [outcome.py](../featctl/outcome.py)、[cli.py](../featctl/cli.py)、[verify.py](../featctl/verify.py) | 纯 API 只用 Markdown 就能批准并交付。批准后变更 INV 或删除已批准 Mock 会被识别。只改实现不用重批 |
| 3. 让证据对应交付内容 | [forge.py](../featctl/forge.py)、[cli.py](../featctl/cli.py)、[bundle.py](../featctl/bundle.py) | 临时 Git 仓库复现「脏树跑绿再撤销」「换 base」「删除已引用证据」「远端 head 落后」。这些结果不能作为当前版本发布 |
| 4. 改进 Decision View | [verify.py](../featctl/verify.py)、[bundle.py](../featctl/bundle.py) 及中英文说明 | 覆盖命令级通过、只写 INV 注释、skip、零字节截图、报告与退出码冲突、CI pending。reviewer 能分辨实测、Agent 说明和未覆盖项 |

更新 [v0.4 行为测试](../tests/test_v04_features.py) 中明确允许批准后 Mock drift 的断言，保留 Tier 1 直用、可选 checker、scoped、环境感知和旧配置的回归用例。使用 `python3 -m unittest discover -s tests -v` 验证。Agent 是否选对场景通过上面的案例走查，Python 单测只覆盖确定性行为。

**本版明确不做**　通用测试框架适配器、七个内置 runner、验证计划 DSL、自动安装工具、自动调度 checker、CI 轮询服务、Memory 晋升或自动 merge。以后每引入一个 CLI 规则，都先写出它能确定识别的具体错误，以及为什么现有仓库和 Skill 无法更简单地解决。
