# 工作区

[English](../../../../user/peval/workspace.md)

初始化并启动工作区：

```console
peval init -r .local/evaluation
peval init -r .local/evaluation --skill skills/peval
peval serve -r .local/evaluation
```

工作区发现与初始化语义由
[workspace reference](../../../../reference/workspace.md) 负责。

失败的 Trial 可以保留**不完整的诊断轨迹**。打开通常的轨迹视图，即可查看异常前收到的
消息和工具活动；Trial 仍保留原始错误状态。Windows 清理告警包含保留路径，不会阻止
有效证据的评分。诊断轨迹不作为评分输入，详见 [Host ACP 契约](../../../../reference/harbor-agents.md#host-acp-agent)。

## 统一配置

在 **配置 → 访问控制** 中勾选可以下载侧栏文件的角色。在 Trial 的「验证」或「Task」
标签页，以及数据集页的 Task 侧栏，可点击预览右上方的 **下载文件**，也可用文件树
上方的 ZIP 按钮打包下载。编辑 Task 时，下载使用已保存的版本。

### 查看与试跑 Judge Rubric

在 Trial 的 **Verification** 面板中展开 Rubric，点击 **实际 Prompt**
可查看已留存的请求、复制消息或下载快照，此操作不调用模型。
点击 **试跑此项**（或勾选多项）可编辑草稿、选择模型预设、预览未发送的
Prompt 并运行。面板直接展示原判定与本次判定及理由，并可展开实际消息。
每个 Trial 只在页面内存中保留最近一次尝试。关闭弹窗、切换 Trial 或站内
页面后仍可查看草稿和结果；刷新或关闭页面后清空。每个页面同时执行一次
试跑，关闭面板不会中止运行；需要停止并丢弃本次结果时请使用 **取消**。
多阶段 Trial 请在工作台中选择对应阶段的行。

在 **配置 → Judge 配置** 中添加试跑配置，或编辑 `peval.toml`：

```toml
[judge]
default_profile = "review"

[judge.profiles.review]
title = "Rubric review"
base_url = "https://api.example.com/v1"
model = "judge-model"
api_key = "${JUDGE_API_KEY}"
reasoning_effort = "high"
```

在启动 `peval` 的 shell 中设置所引用的环境变量。预览不需要密钥，
执行时才需要。CLI 支持相同流程（来源引用和 Rubric ID 请替换为实际值）：

```console
peval judge inspect -r .local/evaluation --source-ref harbor/nightly/job/trial --export-config draft.yaml
peval judge prompt -r .local/evaluation --source-ref harbor/nightly/job/trial --rubric fidelity
peval judge preview -r .local/evaluation --source-ref harbor/nightly/job/trial --rubric fidelity --judge-config draft.yaml --profile review
peval judge run -r .local/evaluation --source-ref harbor/nightly/job/trial --rubric fidelity --rubric completeness --judge-config draft.yaml --profile review
```

可使用 `-p PATH_TO_TRIAL` 代替 `--source-ref`；多阶段 Trial 需添加
`--step NAME`。历史 Trial 缺少任务指令快照时，需要显式提供
`--instruction instruction.md` 或 `--task TASK_DIRECTORY`。
试跑支持通用 YAML Judge，并保留原分数与 Task 文件。
输入、生命周期和权限语义见 [Judge inspection and runs](../../../../reference/judge-runs.md)。
CLI 直接输出结果，Ctrl+C 取消；只有显式导出才写文件。

### 显示自定义指标

将 Trial 数值指标写入 ATIF 的 `final_metrics.extra`，或将分数写入 verifier 的
`reward.json`（Harbor 会将其收录到 Trial 结果）。例如 `{"energy_wh": 2.5}`
对应 `atif.extra:energy_wh`。在 `peval.toml` 中可补充：

```toml
[metrics."atif.extra:energy_wh"]
label = "Energy"
unit = "Wh"
direction = "lower"
```

重新加载配置并扫描后，在 leaderboard 的“列”或 Summary 的“指标”控件中搜索并
启用。Summary 默认选择原有十项，选择同时控制导出。中性指标可用于表格和条形图，
声明方向后可用于雷达图。配置为可选项，详见
[指标说明](../../../../reference/workspace.md#metric-descriptions)。

悬浮指标或缺失指标选项可查看来源、口径、覆盖范围及缺失原因。混合口径汇总保留
数值，并说明不同公式及 Trial 数。Decode TPS 表示包含重试等待的有效输出吞吐率；
JSON 和 Excel 也保留来源信息。

### 评论 Trial 的评分结果

在主页 Leaderboard 打开**视图 → 平铺评分项**，找到要复核的 Trial 和 Step，
点击对应规则或 rubric 的**评分项评论**单元格即可留言。点击评分项 ID 可在验证面板
同时查看判分、评论和自定义列。切回普通 Trial 视图后，**评分项评论数**显示该行
所有评分项的评论总数。

管理员可以从**列**菜单新增自定义列，选择按 Trial 或评分项填写，并按需允许标注员
编辑。设置默认值时，可先勾选目标行，也可应用于所有符合筛选条件的行（包含其他页）。
已经填写的单元格会保留原值。

### 在同一 Task 下比较模型

打开 **Leaderboard 汇总 → 分组方式**，点击**全部**清空当前字段，依次勾选 **Task**
和**模型**，然后点击**应用**。每行显示同一 Task、同一模型的 Trial。在**指标**
中选择 Reward 和活跃耗时，即可并排比较得分与耗时。将**均值**切换为 **P95**，
可查看各组的第 95 百分位数。若只想看平均 Reward 大于 0.5 且小于等于 1 的组，
打开**筛选分组 → 均值**，选择 Reward，输入 `0.5<x<=1` 并按回车。跨 Dataset 有同名 Task 时，先在 Leaderboard
按 Dataset 筛选。

### 查询数据集任务

在工作区内执行命令，或指定工作区根目录，即可导出平铺评分项的 Tasks 表。
用引号包住每个筛选条件，避免 Shell 解释比较符号。

```console
peval view dataset -r .local/evaluation
peval view dataset --filter 'dataset=pbench' --filter 'type=rubric' --include task,id,question
peval view dataset --filter 'tags=Excel' --filter '1<=input_file_count<5' --exclude instruction
```

查询远程工作台时，将工作台地址和标注人员凭据写入本地工作区的 `.env`。
妥善保管该文件，不要提交到版本库。建议使用 HTTPS 或加密隧道。
直接使用 HTTP 会明文传输密码和会话 Cookie。

```dotenv
PEVAL_REMOTE_URL=https://peval.example.com
PEVAL_REMOTE_ANNOTATOR_USER_ID=reviewer
PEVAL_REMOTE_ANNOTATOR_PASSWORD='replace-with-remote-password'
```

```console
peval view dataset --remote --filter 'meta:负责人=reviewer' --include 'task,id,item-meta:状态'
```

如果访问工作台需要使用 Shell 环境变量中配置的代理或私有 CA 证书，在远程查询命令中加上 `--trust-env`。
筛选语法和输出格式见 [Dataset 查询契约](../../../../reference/cli.md#dataset-queries)。

### 其他工作区配置

同一份文件可以配置 Psycheval CLI 与 Harbor host execution：

```toml
description = "Nightly evaluation workspace"

[adapters.psychevo]
default_db_path = "~/.psychevo/state.db"

[harbor.host]
workdir_root = "../workspaces"

[[harbor.datasets]]
id = "pbench"
path = "../datasets/pbench-v1.0"

[[harbor.mounts]]
id = "nightly"
path = "../jobs"
dataset_ids = ["pbench"]

[[acp.agents]]
id = "opencode"
title = "OpenCode"
command = "opencode"
args = ["acp"]
```

使用 `-r`/`--root` 选择工作区。未指定时，`peval` 会从当前目录及其父目录
（或 `PEVAL_ROOT`）发现 `peval.toml`。该文件会经过严格校验，因此应删除
已废弃或拼写错误的字段，而不是依赖它们被忽略。

配置所有权与路径语义由
[workspace reference](../../../../reference/workspace.md) 负责。

仅管理员可访问的**配置**页（`/config`）统一管理轨迹接入、ACP Agent、提示词
资产。点击**添加 ACP Agent**会打开预填 OpenCode
模板的表单面板；已有配置仍可直接编辑可执行文件与参数数组。保存后立即生效，
修改或移除已连接的 Agent 会停止对应进程。仓库 Markdown 文件提供
默认提示词；在配置页编辑后，会在工作区 `prompts/` 目录写入同名覆盖文件；点击
**恢复默认**会移除该覆盖。四份英文提示词及其四份简体中文版是彼此独立的资产，
每一份都能单独自定义或恢复，不会连带修改对应译文。

在**数据集**页 Tasks 上方管理 Dataset 注册；在 Jobs 表格右上角打开
**操作 → Harbor 挂载**管理结果目录。Dataset ID 与路径可直接在注册表格中编辑。注册已有 Dataset 时
只需输入路径，添加 Jobs 挂载时也只需输入 Jobs 路径。目录 basename 合法且未
占用时会直接作为 ID；basename 非法或已冲突时则生成带随机字符串的 path-safe
ID。新挂载默认不关联 Dataset。两个注册区都使用可编辑表格：双击挂载 ID、
Jobs 路径或有序 Datasets 单元格即可编辑，也可编辑 Dataset 的 Harbor 挂载列
调整关联。关联编辑器只补全并接受已注册 ID；从 Dataset 表格新增关联时，该
Dataset 会追加到相应挂载的 evidence 查找顺序末尾。所选挂载可原子移除且不会
删除 Jobs 文件。解除注册同样不会删除 Dataset 文件；如果仍有挂载引用该
Dataset，操作会被拒绝。手写 `peval.toml` 时仍需显式填写 ID。

**数据集**页默认显示全部已注册 Task。点击 Dataset 行筛选下方 Tasks，点击
**清除筛选**恢复全部数据集。管理复选框不会选中 Dataset 或打开详情。点击
Task 行，在可调整宽度的右侧栏浏览文件、预览 Markdown 和编辑；关闭侧栏后
焦点回到该行。切换 Task 前会保护未保存的文件草稿。双击 Task 单元格可重命名，
勾选多行可归档、恢复或永久删除；只有明确点击**同步 manifest** 时才会更新
`dataset.toml`。

将鼠标移到有值的可编辑单元格右下角，按住 **+** 向上或向下拖动。查看预览后松开鼠标即可填充，按 Esc 可取消。
也可将焦点移到起始单元格，按 Alt + ↑ 或 Alt + ↓ 开始填充，用上下方向键调整范围，按回车确认。一次最多修改 128 条记录、1,024 个单元格。
数值和唯一名称末尾的编号向下递增、向上递减，其他值原样复制。填充仅限当前页，覆盖已有值前会要求确认。

管理员可在 Tasks 表格的**列**菜单中创建、编辑或删除自定义列。默认值留空时，列和选项会共享给整个工作区，
各个 Task 的值仍为空；勾选**允许标注人员编辑单元格**后，已登录的标注人员也可在可写原生 Harbor 数据集中填写或修改该列单元格。其他用户已打开的数据集页会在下次自动刷新时同步列定义与权限变更。
在**任务汇总 → 指标**中可勾选 Task 或评分项的自定义列。数值列求和，布尔列统计为真的数量，
下拉和列表列按选项分别计数。点击**恢复默认**可回到任务、规则、Rubric 和评分项四项指标。

**Jobs** 表合并托管运行与挂载目录中的单个 Job，按结果目录去重。在数据集、Agent 和模型的列头可按名称筛选，通过**列**调整显示和顺序。管理员可在**视图**中显示已归档的 Job，在**操作**中归档或恢复勾选的 Job。点击 Trials 数量可预览该 Job 在 Leaderboard 中显示的根 Trial。选择仅显示或排除匹配项，设置条件后由管理员保存，对整个工作区生效。Jobs 列内的数量始终统计整个 Job。点击行查看数据集、Agent、模型、运行时间、
进度、日志和分页结果；外部 Job 仅展示保留结果，不提供进程控制。下方
**新建 Run** 使用相同的任务表，支持搜索、排序和筛选。复选框跨筛选保留任务
选择，点击行只打开只读详情，不改变运行草稿。访客可以选择任务、预览配置，
但不能启动运行。

两张表都显示 **Note**、**Reports** 和实际 Task／根 Trial 数量；不可用的数量
显示为横线。双击 Note，或聚焦后按 Enter，进入多行 Markdown 编辑；保存与取消
均保留换行。备注写入工作区集合 overlay，不修改来源目录。Reports 显示未归档
关联报告数量，点击后进入带相应筛选的报告页。访客可阅读备注和报告；路径、
挂载关系与管理操作仅向管理员显示。

管理员可归档已确认结束的 Job。归档后主页不再发现、筛选、汇总或导出其 Trials，
不会删除文件或改变评分。通过**显示已归档**查看归档时的数量并恢复；恢复后按
正常流程重新发现。Job 归档不会连带归档报告。存储与生命周期规则见
[状态契约](../../../../reference/state-and-data.md#collection-overlays)。

主页、数据集、Jobs、报告和配置共享同一个持久浏览器文档。直接 URL 仍会打开指定
页面，而站内导航及浏览器前进/后退会在不重新加载文档的情况下切换页面。
访问过的页面会保留选择、滚动位置，以及未保存的 Dataset 文件或 Report 绑定
草稿。外部文件系统发生变化时，请使用各页面的重新加载或重新扫描操作；在其他
页面完成的相关变更会让旧页面失效，并在下次进入时刷新。重新加载或关闭浏览器
前，系统仍会对未保存草稿给出警告。

复制地址栏 URL，即可分享当前打开的对象和条件。地址栏会同步详情与查询状态；
在数据集页，选择数据集或打开任务、文件、资源列表、评分项后复制地址，即可一并分享当前列表和汇总图表。
链接恢复筛选、排序、分页、汇总展示，以及选中的
轨迹、步骤或报告标签。已应用的 Saved Views 会携带实际条件，包括浏览器本地 View，
接收者无需保存同名定义。若查询提示已应用的 View 条件过多，请减少所选 View 后重试。
打开链接不会保存 View，也不包含未保存编辑。接收者需要
访问同一工作台，结果反映当前数据。浏览器前进/后退恢复对象和页面导航，条件变化只
替换当前历史项。链接无效或超过 64 KiB 时会显示错误；点击**打开默认视图**可主动
清除链接中请求的条件。具体规则见
[位置契约](../../../../reference/state-and-data.md#shareable-workspace-locations)。

**报告**页在同一个可搜索的列表中展示规范评测报告与导入的报告包。规范正文来自
当前来源的 `analysis.md`，导入正文保存在工作区报告包中。管理员可在详情中编辑
手动关联，并归档、恢复或永久删除任一类报告。使用**未归档**、**已归档**或
**全部**筛选查找报告。本地来源证据无法读取时，保留的报告仍可读取或删除。
损坏的导入报告包仍会出现在列表中，可供删除，但可能无法预览。
已归档报告仍可读取，但不会出现在默认列表或 Home 的
Reports 列中；更新正文不会取消归档。删除会移除正文和管理元数据，保留会话、
Trial 证据及导入原文件。删除后重新发布的报告默认为未归档。具体规则见
[报告数据契约](../../../../reference/state-and-data.md#evaluation-reports)。
访客可以预览两类报告，但不会获得来源路径或修订元数据。

## Psycheval Copilot

在配置页按上例把 OpenCode 等 Agent 加入白名单后，点击管理员页头中的
**Copilot**。连接 Agent 后，选择**新建会话**开始对话，或打开**会话**切换和整理对话。
在会话工具栏选择模型后，新对话会继承当前模型；同一工作区和 Agent 的偏好在页面
刷新后仍会保留。打开已有对话时，仍使用 Agent 为该对话保存的模型。
每个新对话都会以 Agent 的 `plan` 模式启动，打开已有对话时则保留其 Agent 管理的模式。
在输入区选择**图片**添加附件，选择 Agent 指令或打开**提示词**挑选模板。选择来源、Task、step 或报告后，打开**引用**。当前对象默认勾选，关联材料由你选择。
检查所显示的位置后插入文本。引用和提示词追加到已有草稿之后，保持可编辑，
不会自动发送；它们是普通文本，也不会在后续消息中自动续附。来源引用包含
`source_ref`、`peval view tr` 读取指引和真实证据路径。step 同时携带轨迹身份，
避免子轨迹与根轨迹的同号事件混淆。Task 状态是 catalog 中的缓存观察，不是重新
验证的结果。WorkBuddy 引用包含 Dataset 根目录，便于查找祖先配置和共享 verifier。

提示词按中文和 English 分组，界面语言优先，八个模板都可选择，不会自动选中。
工作区自定义文本保持原样，配置页继续标明覆盖状态。Agent 指令保留正文和图片，
选择后等待你发送。

可选择、粘贴或拖入 PNG、JPEG、WebP、GIF。剪贴板同时有文本与图片时优先粘贴
文本。图片保持原始字节，输入区显示预算用量和剩余量，也支持仅图片消息。
Agent 不支持图片或图片超限时会拒绝并保留草稿；普通文件不会上传。本地准入
不能保证满足 Agent 或提供商对整段会话的图片限制。

切换工作台页面时抽屉保持打开。同一 controller 内的草稿按会话保留，异常断连后
重连也会保留；显式断开、更换 Agent、刷新页面或销毁 controller 后不再保证。
明确未交付的失败会保留已提交草稿，不覆盖后来的编辑。需要合并时，使用
**追加未交付草稿**显式追加；合并超限时保留双方内容。交付结果未知时不会自动重发。

连接通知和错误保留在所属实时会话中。历史消息中的引用仍是文本，不会添加到新草稿。
任何回合结束后，包括取消，工作区都会刷新 catalog，因为
工具可能已经提交报告。未配置 Agent 时，连接控件会跳转到**配置**页的 ACP 表单。

引用会向配置的本地 Agent 披露真实位置。直接读取文件不会经过 Psycheval HTTP
接口的脱敏处理，也可能需要 Agent 权限确认。报告的只读标签是操作指引，不是
OS 沙箱；规范报告仍通过 `peval publish evaluation-report` 发布。

请先在 Psycheval 外部配置 Agent。以 OpenCode 为例，Provider 需要认证时，应在
终端运行 `opencode auth login`。面板会展示消息、计划、工具进度、权限和信息请求、
模式、配置、用量以及 Agent 持有的会话历史；不同会话可以并行工作，同一会话只
接受一个活动 Prompt。断开连接或关闭 `peval serve` 会终止网关子进程。对话只
保留在 Agent 状态中，不会导入为评测证据。

展开工具行可以检查结构化结果。可识别的 Execute、Read 和文件变更调用会分别
显示为终端、源码和 Diff 卡片；其他调用仍保留独立的输入与输出区域。较长的源码
和 Diff 正文会先保留头尾，展开后显示全部内容。每个可用的**复制**操作只复制该
区域的语义正文，例如原始命令输出或文件文本，不包含卡片标签、行号 gutter 或命令
展示信息。

ACP Agent 会继承 serve 进程的环境变量与操作系统权限。请只配置可信可执行文件，
也不要把抽屉中的权限卡片当作文件系统或进程沙箱。完整访问和持久化规则见
[workspace reference](../../../../reference/workspace.md)。

## 自由评测报告

在 Psycheval checkout 根目录中，通过 `peval init -r .local/evaluation
--skill skills/peval` 显式安装仓库 Skill。该参数会完整替换工作区中的同名副本；
普通 `peval init` 不会安装 Skill。安装或替换后，请新建一个 Copilot 会话，插入
Harbor Trial 或导入本地会话的引用。输入非空白的评测要求，并在消息或引用文本中
提供有用依据，例如 Task、报告、分析时读取的 Task 上下文或 Skill 路径，并明确要求读取 Skill。
Psycheval 不会发现、校验这些材料，也不会判定其评测权威性。一个回合包含多个
来源且发布目标不明确时，Skill 会先询问目标来源。批量评测需要逐份审阅和发布。

Skill 会在 plan 模式下生成标准 Markdown 报告草稿。模板包含评测要求与所提供的
依据、结论摘要、评测问题与覆盖范围、发现、已观察到的优点、改进建议、指标，
以及局限性与置信度。报告会区分保留的 Trial 证据、分析时读取的实时上下文、用户
提供的材料和分析推断，不会声称实时内容等同于 Trial 运行时状态。

每次修改后都应重新审阅完整草稿。发布前，请手动切换到 execute/build 模式，并
明确确认当前草稿。这项审阅由 Skill 工作流保证，不是服务端审批凭据。发布器会
原样保存已审阅的 Markdown：

```console
peval publish evaluation-report -r .local/evaluation \
  --source-ref <ref> -p <approved-draft.md>
```

Harbor parent Trial 与 MultiStep 阶段引用共用 parent Trial 的 `analysis.md`；
导入的本地会话使用对应 cell 的 `analysis.md`。发布不使用修订标识，也没有单独的
替换参数。已有报告会由本次已确认的发布原子替换；并发发布会串行完成，最后完成的
写入生效。目录刷新后，主页 Trial 详情与**报告**列表都会读取这份规范
文件。

## Serve 访问

绑定非本地地址前，遵循
[workspace reference](../../../../reference/workspace.md) 中的访问规则。

将分析报告导入指定的本地 Trial-cell source reference：

```console
peval import analysis -r .local/evaluation \
  --source-ref runs/default/psychevo/<session>/<cell> \
  -p analysis.json -p analysis.md
```
