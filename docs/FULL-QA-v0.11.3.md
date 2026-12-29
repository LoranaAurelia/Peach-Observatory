# 0.11.3 全规格核对与验证记录

日期：2026-11-05。逐节读取 [SPEC-v0.2.md](SPEC-v0.2.md)，并将其 A01–A46 与当前源码、测试和实际浏览器记录分别对照。本文件不把“存在代码”“受控测试通过”“真实浏览器操作成功”当成同一种证据，也不将 46 行都有记录解释为 46 项完整验收通过。

本轮完整自动回归已通过 335 / 335 项，另跑无第三方依赖子集 17 / 17 项通过。Chromium 实际检查覆盖普通流程、三项 HTTP 权限限制、双标签恢复、下载与清理、指定九视口、新生产构建及隔离模拟 CDN 前置；范围详见下方 B1–B7。真实付费模型、实体设备授权与公网部署仍未完成；历史记录仅作对应版本基线。

## 本轮修复与验证范围

- 脱敏导出根据保留的证据重算结论及总结数字，不改写当前页面的原报告。
- DETAIL 在断点切换重挂载时保留同一章节的 RAW / EXPLAIN、显示原值及复制反馈；换章节或关闭才重置敏感视图。交互控件附近暂停排队跟随，避免布局变化移动首击目标。
- 恢复读取 / 租约失败仍保留旧检查点身份；恢复、丢弃、清理与新建相互隔离，旧回调不能撤销新会话。
- 清理进行中页脚显示正在清理，未确认时不再声称仅页面留存，完成时仅说明本页报告可回看；只读页显示“只读历史，不再保存进度”，不因旧存储状态宣称当前存档仍存在。AI 不可用不武断诊断为缺模型密钥；合法非整小时配置显示准确期限。
- 本地采样值与模型摘要使用不同的长度 / 范围约束，保留可解释的本地结果；取消后的微任务不启动新探测。
- 服务端和前端使用共享 AI 台词守卫，拒绝错误角色自称及明显的设备、删除或身份断言；固定事实历史采用独立可读性检查，恢复不因 Linux、尺寸数字或较长事实文本误丢合法 AI 来源。真实本机 HTTP 路径覆盖四阶段、十一场景与取消 / 超时 / 无效结果。
- 提示词同步“没有记录不证明未执行”的边界，也不让总结自行判断清理已经或尚未发生；这类事实仍由程序的当前记录表达。
- 网络协议观测点根据实际可信转发链标注；请求接收和空闲连接有界限，路由前解析 / 接收错误也禁止缓存且不回显输入。

上述具体条件由新测试和最终执行日志支撑；并不表示已对每种输入穷举、已调用真实模型或已在公网部署。

## 证据层级与文件索引

矩阵的“源码”列只确认控制路径存在；“受控测试”列列出覆盖该行为的文件，包含模拟浏览器接口、fake IndexedDB、测试时钟、Fastify 注入和本机 HTTP。本轮完整执行结果另列，文件存在本身不等于某个外部场景已验证。“浏览器”列必须对应实际操作；历史标记不自动升级为本版验证。

| 索引 | 当前源码 |
| --- | --- |
| S1 会话 | [session.ts](../apps/web/src/session.ts)、[App.svelte](../apps/web/src/App.svelte)、[api.ts](../apps/web/src/api.ts)、[disclosure.ts](../apps/web/src/disclosure.ts) |
| S2 恢复 | [repository.ts](../apps/web/src/recovery/repository.ts)、[history-copy.ts](../apps/web/src/recovery/history-copy.ts) |
| S3 展示 | [presentation.ts](../apps/web/src/player/presentation.ts)、[viewport/controller.ts](../apps/web/src/viewport/controller.ts)、[Result.svelte](../apps/web/src/components/Result.svelte)、[Detail.svelte](../apps/web/src/components/Detail.svelte)、[Modal.svelte](../apps/web/src/components/Modal.svelte)、[Busy.svelte](../apps/web/src/components/Busy.svelte)、[detail-state.ts](../apps/web/src/components/detail-state.ts)、[viewport/interaction.ts](../apps/web/src/viewport/interaction.ts) |
| S4 观测 | [local.ts](../packages/probes/local.ts)、[runner.ts](../packages/probes/runner.ts)、[permissions.ts](../packages/probes/permissions.ts)、[observations.ts](../packages/story/observations.ts) |
| S5 事实与内容 | [rules/index.ts](../packages/rules/index.ts)、[composer.ts](../packages/story/composer.ts)、[content.ts](../packages/story/content.ts)、[privacy.ts](../packages/story/privacy.ts)、[contracts/index.ts](../packages/contracts/index.ts) |
| S6 服务端 | [app.ts](../apps/server/src/app.ts)、[frontend.ts](../apps/server/src/frontend.ts)、[http-security.ts](../apps/server/src/http-security.ts)、[network/geo.ts](../apps/server/src/network/geo.ts) |
| S7 作业与数据库 | [jobs.ts](../apps/server/src/ai/jobs.ts)、[provider.ts](../apps/server/src/ai/provider.ts)、[database.ts](../apps/server/src/sessions/database.ts)、[identity.ts](../apps/server/src/admission/identity.ts)、[narration.ts](../packages/story/narration.ts) |
| S8 验证与配置 | [verification.ts](../apps/web/src/verification.ts)、[verification.worker.ts](../apps/web/src/verification.worker.ts)、[config/public.ts](../packages/config/public.ts)、[config/server.ts](../packages/config/server.ts)、[check-boundaries.mjs](../scripts/check-boundaries.mjs) |
| S9 外观 | [Logo.svelte](../apps/web/src/components/Logo.svelte)、[Telemetry.svelte](../apps/web/src/components/Telemetry.svelte)、[style.css](../apps/web/src/style.css)、[terminal.css](../apps/web/src/terminal.css) |

历史浏览器索引：H10 = [0.10.1 验收记录](ACCEPTANCE.md#0101-验证记录历史基线)，H11 = [0.11.0 CDN / 安全报告](SECURITY-AUDIT-v0.11.0.md)，H12 = [0.11.1 文案报告](COPY-QA-v0.11.1.md)，H13 = [0.11.2 诚实性报告](HONESTY-QA-v0.11.2.md)。它们的视口、运行方式与未验证边界保持不变。

## 本轮真实浏览器证据

B1–B5 使用 Chromium 和当前开发预览，B6–B7 使用新生产构建的隔离副本。视口通过同源 iframe 原位切换，保留同一会话。尺寸结论来自实际 DOM 测量和关键页面目视检查，没有为每个页面 / 状态保存独立截图，也不等于实体手机或所有章节组合通过。

| 索引 | 实际操作与结果 |
| --- | --- |
| B1 普通流程 | 普通五章 → 独立网络允许 → 定位 / 摄像头 / 麦克风三个 HTTP 非安全上下文受限结果 → 总结。三项均未请求物理设备权限。总结 28 条观测、18 条当前可读、10 条缺失，记录 3 项权限尝试、0 项无记录。 |
| B2 双标签与恢复 | 第二标签先被租约锁定，再显式接管，旧页转只读；清空旧页没有删除新写者的记录。刷新询问、接管后仍保留 28 条观测，14 条当前可读、14 条缺失，没有重新执行实验。 |
| B3 九视口 | 320×568、360×800、390×844、430×932、768×1024、1024×768、1440×900、1920×1080、844×390 的已检查页面整页横向溢出均为 0。覆盖入口、帮助、五个本地章节、网络门 / 结果、权限门、摄像头说明 / 结果、总结 / 恢复 / 清理及 DETAIL 的 EXPLAIN / RAW。RAW 状态跨九档保持；最初发现的重置问题修复后已重跑。 |
| B4 详情与阅读操作 | DETAIL 首击恢复正常；复制按钮显示已复制；Esc 关闭详情，Home 阅读，LATEST 最终到达 `scrollTop = scrollHeight - clientHeight`。本轮复制状态成功不替代此前对剪贴板字节的单独断言。 |
| B5 实际导出与结束 | 下载所得 JSON 为 21487 字节，已解析检查 `version=0.11.3`、28 条 observations、14 条可读值、10 段 history；敏感值和会话 ID 未出现，摘要与脱敏数据一致。结束显示本机 `confirmed_deleted`、AI 服务端 `not_created`。下载检查不代表真实 AI 远端删除已验证。 |
| B6 新生产构建 | 全新隔离副本以 `NODE_ENV=production` 和最新 `dist/` 冷启动，普通五章 → 跳过网络 → 摄像头说明鼠标首击 / Esc 取消 → 全跳过总结通过。24 条记录 / 17 条可读 / 7 条缺失，0 条权限尝试 / 3 项无记录；关闭暂存开始，结束页显示“本页报告可回看”，刷新回入口无恢复卡。未连接公网，也未捕获完整网络 HAR。 |
| B7 隔离模拟 CDN | 新 `dist/` 经本机测试前置加载，入口及 AI 说明列出测试 CDN、政策、连接元数据与 API 流经范围、日志不能由本页清除。只查看 AI 说明，没有开始验证或调用模型。普通五章后允许网络，DETAIL 显示“接口报告”；RAW 对应合成地址 `198.51.100.70`、HTTP 1.1、`configured-proxy-to-application`、`visitorTls: unavailable`、未配置本地数据库。总结 25 条 / 18 条可读 / 7 条缺失，0 条权限尝试 / 3 项无记录。测试前置不进交付包，不是商业 CDN 节点或公网实测。 |

## A01–A46 验收矩阵

“—”仅表示本次未发现该行额外的实现缺口，不表示该行外部验收已完成。所有自动检查即使通过，也不能代替同一行尚缺的真实浏览器、设备、模型或部署证据。

| 编号 / 条件 | 源码核实 | 受控测试文件 | 真实浏览器证据 | 外部未验证 | 未实现或偏离规格 |
| --- | --- | --- | --- | --- | --- |
| A01 普通模式独立结束 | S1 按普通分支收集、推进、总结、清理；S4 不调用外部查询。 | `session`、`readability-recovery`、`recovery-extended`、`finish-honesty`、`full-observation-qa` | B1/B5/B6；H10–H13 为历史补充。 | Firefox / Safari / 真机完整流程。 | — |
| A02 网络与 AI 分别同意 | S1 `network(true)` 与 AI 启动分别记收据；S6 校验 consent / Origin，AI 使用白名单摘要。 | `session`、`server`、`frontend-security`、`full-ai-qa` | B1 独立网络确认；无真实付费 AI 上传。 | 真实付费模型前的完整浏览器请求记录。 | — |
| A03 拒绝网络仍可继续 | S1 `network(false)` 转权限门，可直接总结。 | `session`、`narrative-branches`、`finish-honesty` | B6 跳过网络后进入权限说明并总结；H10 为历史补充。 | 各真机及系统权限组合。 | — |
| A04 滚动 / DETAIL / 切换不重播 | S3 唯一 ScrollController 保留锚、取消排队跟随；DETAIL 只选已有 block。 | `viewport`、`presentation`、`presentation-task`、`detail-state` | B3/B4 原位切换、DETAIL、Home / LATEST；H10 阅读锚历史。 | 全历史位置、字体加载、真机旋转 / 选区组合。 | — |
| A05 同快照、回复门 | S5 compose 由所选观测和结论生成历史；S1 `next(blockId)`、Presenter 和 gate 延时隔离推进。 | `session`、`lifecycle`、`evidence`、`presentation-task` | B1/B2 的章节推进与恢复；不覆盖全部异步交错。 | 真机后台回收及全部异步交错。 | §8.2 未采用显式 reducer / effects runner，见下方架构缺口。 |
| A06 DETAIL 对应证据 | S3 展示来源、状态、语义、时间、快照；遮罩复制与原值视图分开。S5 导出重算脱敏摘要。 | `detail-copy`、`frontend-security`、`export-honesty`、`format-readability`、`detail-state` | B3/B4/B5：详情、复制反馈及实际下载 JSON 检查。 | 其他浏览器的剪贴板权限、下载行为。 | — |
| A07 快进不伪造任务完成 | S1 busy 与 S3 演出相互独立；任务耗时来自单调时钟，中断保留状态。 | `presentation-task`、`lifecycle`、`finish-honesty` | H10/H12 后端停止失败分支；B1 受限任务结果。 | 真机长等待与真实模型延迟。 | — |
| A08 连点 / 长按不穿门 | S1 busy 即时锁、历史 ID 检查、gate 延时、重复键拦截；权限确认另行准备。 | `session`、`recovery-extended`、`full-copy-qa` | H10 Enter 长按 900ms；B4 修复 DETAIL 首击，不等于本轮重测全部授权门。 | 真触摸长按、快速多指及所有授权门组合。 | — |
| A09 九视口 / 横屏可读 | S9 单列 / Inspector、窄屏 Logo 与正文分离、低高度规则。 | 未见独立自动几何断言；`responsive.html` 是人工 QA 工具。 | B3 指定九视口及列出的页面；关键位置目视。 | 全章节 / 弹窗 / 长 RAW 组合、真机及 Safari。 | — |
| A10 运行时 FIGlet | S9 `figlet.parseFont/textSync`，只导入 ANSI Shadow；ResizeObserver 实测宽度决定单块 / 双块 / 紧凑文字。 | 未见独立 Logo 运行时 / 尺寸自动断言；依据源码与浏览器实测。 | B3 入口九档；H10 运行时字形测量。 | 真机字体回退、跨浏览器和完整启动表现预算。 | — |
| A11 SIM 与事实分离 | S9 装饰种子独立、SIM 标记、`aria-hidden`；不写 observations。 | 静态源码核对，相关呈现随前端回归覆盖。 | B3 入口 / 主流程呈现；仍无真实屏阅器证据。 | 屏阅器和长期后台资源使用。 | — |
| A12 AI 有限职责与回退 | S6 无任意 prompt / tools 入口；S7 Schema、引用、场景和共享台词守卫；S1 普通回退不自动重发。 | `full-ai-qa`、`provider-http`、`ai-voice`、`lifecycle` | 历史仅 AI 说明；没有付费生成 UI 实测。 | 真实模型自然性、事实越界率、延迟及账单。 | 生成仅 intro / outro；检查不能证明全部自由文本无幻觉。 |
| A13 独立权限与迟到流停止 | S1 每项新点击，S4 仅元数据、取消 / 超时停止迟到 tracks；S5 敏感白名单。 | `lifecycle`、`recovery-extended`、`finish-honesty`、`frontend-security`、`full-observation-qa` | B1 三项 HTTP 受限，均未请求物理权限。 | 实体相机、麦克风、定位与原生权限框。 | — |
| A14 原子配额与预算 | S6/S7 事务准入、会话+阶段唯一键、单会话并发与最坏费用预留、会话 / 日预算。 | `server`、`backend-edgecases`、`full-ai-qa` | 无真实付费浏览器证据。 | 实际提供商计费、负载及目标部署。 | 无独立单会话累计 token 账本；当前使用字节 / 输出上限、调用数和费用限制。 |
| A15 幂等且如实清理 | S1 保留已有删除证据、失败可重试；S6 绑定会话删除；S7 独立配额保留。 | `cleanup-honesty`、`restore-cleanup-failure`、`recovery-extended`、`full-copy-qa` | B5 本机确认删除 / AI 未创建；H10 后端离线普通清理。 | 真实 AI 远端删除和基础设施日志留存。 | — |
| A16 缺失 / 4g 不误判 | S5 先检查合法可读值、时间 / 语义 / 快照，再比较；ASN 与地区分开。 | `rules-core`、`evidence`、`narrative-honesty`、`content-edgecases`、`full-observation-qa` | B1/B2 受限和恢复缺值；H13 地区 / Worker 证据边界。 | 真实设备 / 隐私浏览器样本与 MMDB 准确性。 | — |
| A17 关闭后迟到结果失效 | S1 generation / active / closed；S4 停止迟到流；S7 terminal 状态和父会话期限限制回写。 | `session`、`recovery-journeys`、`lifecycle`、`full-ai-qa` | 受控回归为主；无真实提供商迟到回调证据。 | 真实网络 / 模型取消与计费状态。 | — |
| A18 键盘与屏阅器 | S3 语义按钮、焦点管理；Logo / Spinner 隐藏，完整段落 `aria-live`，不逐字宣布。 | `modal-focus`、SSR 前端测试。 | B4 Esc / Home / LATEST；H10 Enter / 焦点、H11 Tab。 | 真实屏幕阅读器、完整键盘全流程。 | 无已完成的屏阅器验收。 |
| A19 减弱动画 / 后台恢复 | S1 matchMedia、visibility / pageshow / pagehide 保存及租约检查；S3 暂停演出时钟；S9 后台停装饰。 | `presentation-task`、`presentation`、`session`、`recovery-journeys` | B4 阅读控制；真机后台 / BFCache 未完整测。 | 系统回收、BFCache、节能模式和动态设置变化。 | — |
| A20 不可信文字不执行 | S3 Svelte 文本插值无任意 HTML；S4 清洗和深度 / 长度界限；S6 白名单头；S7 输出限制。 | `frontend-security`、`backend-security`、`full-backend-qa`、`full-ai-qa` | 既有 SSR 证据不等于真实 DOM 渗透。 | 全部浏览器注入路径及第三方基础设施。 | 有限模式检查不能证明全部语义安全。 |
| A21 接收方与声明一致 | S8 仅 OpenAI Responses 固定端点；S7 禁重定向；S6 公开实际 deliveryProvider，失败不切供应商。 | `config`、`backend-security`、`frontend-security`、`provider-http` | B7 模拟前置的入口 / AI 说明与网络观测点；H11 为历史补充。 | 实际服务商账户 / 政策、CDN 配置与真实请求链。 | — |
| A22 白名单短期数据 | S5 检查点 / 导出白名单；S6 logger=false、API no-store；S7 0600、到期删表、不存输入正文。 | `frontend-security`、`database`、`database-migration`、`cdn`、`full-backend-qa` | B2 脱敏恢复、B5 下载 / 本机清理；H11 测试 edge 隔离。 | 公网访问日志、备份、快照、提供商与主机留存。 | 代码无法代替线上数据与日志审计。 |
| A23 回退后保留 AI 留存说明 | S1/S5/S7 根据已发送或可能提交迹象披露；旧检查点不证明未发送。 | `ai-disclosure-honesty`、`content-edgecases`、`cleanup-honesty` | B5 普通 AI 未创建；真实 AI 回退未测。 | 真实供应商留存 / 删除政策执行。 | — |
| A24 NAT 拒绝不封普通 | S6 Cookie+IP HMAC 配额只限制 AI；S1 普通路径独立；外置错误说明共享出口。 | `backend-edgecases`、`server`、`full-ai-qa` | B1/B5 普通可用；无共享 NAT 多客户端 UI 实测。 | 真实 NAT、IPv6 /64 和多用户体验。 | — |
| A25 询问后才恢复 | S1 init 只载候选 / 公共配置，接受后 claim 并恢复；S2 校验期限和 Schema。 | `recovery-journeys`、`restore-cleanup-failure`、`session` | B2 刷新先询问、锁定后接管。 | 新文档完整请求跟踪、被驱逐 / 损坏的真浏览器存储。 | — |
| A26 历史 / 种子 / 锚 | S2/S5 保存 ID、seed、viewport；恢复演出补全；受控文案 / 规则更新有提示，敏感原值省略。AI 首尾与固定事实分别校验，合法同版历史保持。 | `recovery`、`readability-recovery`、`restore-honesty`、`viewport`、`full-ai-qa` | B2 保留记录并重算，B3 保持同页详情状态。 | 全部布局、版本及可访问性阅读锚。 | 有限显示迁移不等于完整版本兼容，见 A41。 |
| A27 权限恢复需新点击 | S1 恢复只补中断记录，重新进入说明时 query Permissions；S4 仅新点击调用设备。 | `restore-honesty`、`recovery-extended`、`finish-honesty` | B1 受限实验、B2 恢复不重做；无原生权限框重载。 | 系统设置返回、原生授权框期间重载和真机权限状态。 | — |
| A28 AI 恢复 / 续验不重扣 | S1 先 GET 已有状态、保留 operationId；S6 renew 绑定现会话；S7 阶段唯一、不因读取计费。 | `full-ai-qa`、`server`、`verification`、`session` | 未做完整 AI 浏览器恢复链。 | 浏览器 PoW、真实模型断连和账单。 | — |
| A29 绝对服务端期限 | S6 `min` 本机/服务端上限，renew 不改 expires；S7 子记录继承；不信任客户端余额/时钟。 | `server`、`backend-edgecases`、`database` | 未做跨 24 小时墙钟浏览器实验。 | 真实长时运行、主机时钟调整。 | — |
| A30 拒绝 / 定时 / 启动清理 | S6 入口期限、会话定时器、最长 60 秒补扫；S7 启动清过期并把运行作业置 uncertain。 | `database-migration`、`backend-edgecases`、`server` | B5 只验证本机显式清理。 | 长时间停机 / 重启、磁盘介质、宿主快照。 | 不保证停机期间准点物理擦除。 |
| A31 文案与提示词外置 | S5 JSON 分职责 / 章节；S7 按阶段组装服务端提示词并存 prompt hash；S8 防客户端导入。 | `rules`、`evidence`、`full-copy-qa`、`ai-voice` | B1–B5 现有中文；非默认期限由 SSR 覆盖。 | 全文编辑与新语言交付检查。 | 少量品牌 / 终端短标签内联，尚非全部 typed message key。 |
| A32 内容编译与 fallback | S5 有内容索引、SceneId 和插值；规则只输出 key；S8 边界脚本解析 JSON。 | `rules`、`evidence`、`narrative-branches` | 单一 zh-CN 无语言切换实测。 | 后续完整语言包人工审阅。 | 无 locale loader、整场景 fallback、全量 typed key / 插值编译；不得标完成。 |
| A33 配置与文案同步 | S8 strict Schema、关系校验、公开投影；配置秒数转精确时长；HTTP 超时同样校验。 | `config`、`full-copy-qa`、`full-backend-qa`、`format-readability` | 默认配置 B1–B5；非整小时配置是 SSR 用例。 | 目标服务器环境变量、实际价格与预算。 | 没有多环境配置目录加载层；仅基础文件及白名单环境覆盖。 |
| A34 前端无秘密 / 私人素材 | S8 静态导入边界；S7 提示词只在服务端；已读提示词为公开项目角色与约束，无私人聊天素材。 | 边界脚本检查已知服务端目录及环境引用；`frontend-security` 验证数据白名单。构建成功本身不证明无秘密。 | 无仅凭 UI 可证明的证据。 | 发布包 / 生产环境密钥及供应链审计。 | 定向源码 / 产物扫描不能保证发现所有秘密。 |
| A35 绕过 UI 不获准入 | S6 官方 proof 校验、签名 / 到期 / action / subject；不接受 passed 标志。 | `server`、`backend-edgecases`、`full-ai-qa`、`verification-worker` | 未完成浏览器验证入口端到端。 | 真浏览器 Worker 兼容与生产访问控制。 | — |
| A36 proof 原子消费 / 幂等 | S6 事务内重查 consumed / operation / quota，合法重传同一会话。 | `server`、`backend-edgecases`、`full-ai-qa` | 无真实多浏览器并发准入证据。 | 生产负载；多进程非当前单机设计。 | — |
| A37 清理 / 恢复不重置配额 | S7 quota 独立，首次提交启动窗口；续验不加预算，准入与提交均查预算。 | `backend-edgecases`、`server`、`full-ai-qa` | 普通清理不证明真实 AI 配额行为。 | 部署重启持久策略和真实模型账单。 | 默认 tmpfs 重启丢配额已在部署说明披露。 |
| A38 IDB 失败可降级 | S1 保存失败改 memory；S2 blocked / versionchange / 无效写入拒绝；旧检查点身份仍用于清理。 | `recovery-extended`、`restore-cleanup-failure`、`full-copy-qa` | H10 暂存关闭后刷新；本轮存储失败主要受控测试。 | 无痕会话、浏览器驱逐、真实磁盘不足。 | — |
| A39 普通恢复无远端画像 | S1 standard 恢复不走 AI 状态 / PoW；S5 不上传 checkpoint。公共 `/api/config` 不是画像请求。 | `ai-disclosure-honesty`、`readability-recovery`、`server` | B2 普通恢复不重做实验；不声称完整网络捕获已验收。 | 生产脚本 / CDN 日志与第三方注入。 | — |
| A40 单写者与撤销 | S2 事务租约 / epoch / revision / 撤销标记；S1 代际检查，discard 期间锁动作。 | `recovery`、`recovery-journeys`、`restore-cleanup-failure` | B2 真实双标签接管、只读页清空及再次恢复。 | 真浏览器储存驱逐、进程崩溃、通知丢失组合。 | — |
| A41 升级与不可迁移 | S2 version 1 / Schema 校验、incompatible 显示重开；history-copy 做有限文案 / 规则更新；S7 SQL 元数据增列。 | `database-migration`、`readability-recovery`、`restore-honesty` | B2 同版恢复；H12/H13 历史文案 / 规则更新。 | 多旧版本 / 新部署组合。 | 缺显式 checkpoint Schema 迁移表和不可迁移历史的只读回退。 |
| A42 客户端篡改不获服务端权限 | S6 HttpOnly 签名 Cookie、会话绑定、strict 输入；S7 权威预算 / 阶段状态。 | `server`、`backend-edgecases`、`frontend-security`、`full-backend-qa` | 未做目标站跨域 / Cookie 全链验证。 | 真实部署 origin / proxy / TLS 边界。 | 客户端事实不等于经验证的真实硬件，已明确此边界。 |
| A43 上游不确定不重发 | S7 HTTP 故障 / 中止转 uncertain、保留最坏费用、不生成替代任务；S1 可普通回退。 | `full-ai-qa`、`provider-http`、`backend-edgecases`、`session` | 无真实付费供应商断流验证。 | 提供商接收 / 计费 / 取消语义。 | 当前不查询供应商任务状态，不能确认时普通回退。 |
| A44 政策只重询受影响范围 | S1 恢复或 renew 检测 policyVersion，变更后不发新付费阶段；S8 不暗换端点。 | `recovery-extended`、`backend-edgecases`、`config` | 未执行政策升级交互验收。 | 实际供应商 / CDN 政策更换。 | 未实现逐范围政策重同意；目前回退普通模式。 |
| A45 验证 Worker / 取消 / 分时 | S1 动态 import、PoW 完成后才 local；S8 取消 / 隐藏 / 超时终止 Worker 并清监听。 | `verification`、`verification-worker`、`full-ai-qa` | 未完成浏览器 PoW 端到端；Node Worker 不充当浏览器证据。 | Android / iOS 低端性能、兼容失败与热量。 | 没有低端手机调参验收。 |
| A46 结束停止保存且失败如实 | S1 closed 阻止 persist，先本机撤销后条件远端删除，内存回看 / 清空独立；失败页脚不声称仅页面保留。 | `cleanup-honesty`、`restore-cleanup-failure`、`full-copy-qa`、`session` | B5 实际本机清理和内存回看；不等于真实 AI 远端清理。 | 真实 AI 远端清理、平台备份和日志。 | — |

上表测试文件均位于 [tests/](../tests/)，文件名省略 `.test.ts`。受控测试有明确断言，但不构成对应外部环境已经通过。

## 未完成规格与较窄实现

1. **状态架构**：SPEC §8.2 指定显式 TypeScript reducer + effects runner；当前为 SessionController 编排，配合 Presenter、Repository 和 ScrollController。已有明确边界及大量竞态测试，仍不能称满足该结构要求。本轮不为形式要求进行高风险架构重写。
2. **内容编译与语言**：`content.ts` 静态导入 zh-CN，只有部分类型 / 引用 / 插槽测试；没有运行时 locale loader、整场景 fallback、全量 typed key 编译和语言变更流程。少量固定品牌及终端标签仍在组件内。
3. **完整迁移**：仓储拒绝非 version 1 或不可读 Schema；已有 SQLite 增列和受控历史文案 / 规则更新。没有正式 checkpoint Schema 迁移表、不可迁移历史只读查看和所有旧版本兼容证明。
4. **逐范围政策重新同意**：版本变化阻止新付费调用并退回普通，保留历史；未实现仅对受影响范围弹出新同意的完整流程。
5. **预算和配置的实现范围**：独立累计 input/output token 账本未实现，当前依靠每阶段字节 / 输出上限、最多调用数及最坏费用预留限制。环境配置是基础 JSON + 白名单环境变量，没有独立多环境覆盖目录。它们与真实计费 / 部署验证分开记录。
6. **观测目录**：已有 Canvas、OfflineAudio、六字体白名单等独立演示；没有看到 SPEC §9.1 所列的单独组合指纹摘要。未为补齐表格而扩大采集面。深度 TLS、DNS、STUN、PNG 及英文叙事本来属于后续扩展，不计为 v1 已承诺能力。
7. **真实外部验收**：真实付费模型、实体设备成功授权、Safari / iPhone / Android、完整屏幕阅读器、最低支持设备 PoW 性能、目标 VPS / Docker、公网 TLS / CDN、实际 MMDB 数据和基础设施日志 / 备份仍需实际环境验证。

## 依赖审计

本轮重新执行在线 `npm audit --omit=dev`，结果为 **0 条生产依赖已知漏洞**；全部依赖审计返回 **2 条 low 受影响包条目**，属于同一个 deepmerge / Svelte Vite 插件依赖链公告 [GHSA-gcqx-w48m-w2h4](https://github.com/advisories/GHSA-gcqx-w48m-w2h4)。本轮核对公告仍无修复版本；已定位调用在构建配置合并，未找到生产访客请求通路。

这是仍存在的开发依赖风险，不是“全部依赖零漏洞”，也不是扫描可以保证无漏洞。原始输出见 [生产依赖 JSON](security/npm-audit-production-v0.11.3.json) 和 [全部依赖 JSON](security/npm-audit-all-v0.11.3.json)；旧 0.11.0 安全报告及原始文件不改写为本轮报告。

## 最终自动执行

`npm run verify` **335 / 335 项通过**，失败 / 取消 / 跳过均为 0；Svelte 检查零错误、零警告，TypeScript、前后端导入边界与生产构建通过。Vite 转换 275 个模块，主 JS 为 324.18 kB，gzip 为 104.92 kB。`npm run test:offline` **17 / 17 项通过**，它是完整测试的子集，不相加。

| 本轮新增覆盖 | 项数 |
| --- | ---: |
| `export-honesty.test.ts`：脱敏导出及报告不变 | 4 |
| `restore-cleanup-failure.test.ts`：失败恢复身份、租约与丢弃互斥 | 6 |
| `full-ai-qa.test.ts`：四阶段本机 HTTP、幂等、费用、取消、守卫与历史冻结 | 8 |
| `full-backend-qa.test.ts`：协议观测点、接收超时、原始错误与后台作业 | 14 |
| `full-copy-qa.test.ts`：实际 App SSR 状态、期限与恢复动作说明 | 7 |
| `full-observation-qa.test.ts`：实际探测函数配受控浏览器接口、缺失 / 取消 / 媒体及定位边界 | 15 |
| `detail-state.test.ts`：详情重挂载、复制状态及交互隔离 | 4 |
| `ai-voice.test.ts`：提示词记录边界 | 1 |
| `viewport.test.ts`：控件交互防止排队跟随移动点击目标 | 1 |

新增 60 项已包含在 335 项中；各代理的定向测试子集和既有 2442 组状态矩阵不能另外累加。完整输出见 [TEST-RESULTS-v0.11.3.txt](TEST-RESULTS-v0.11.3.txt)。GitHub Actions 配置了同样的验证命令，但本轮未据此声称远程 CI 已运行成功。

本轮浏览器下载事件等待通道曾超时，但文件实际已落地；依据文件时间、版本及创建时间定位本次文件，并解析检查了内容，因此不把通道超时写成下载失败。生产浏览器控制台可见的扩展元数据错误属于 `chrome-extension`，没有将其归为项目错误；本轮没有因此宣称所有日志或网络请求均已审计。

B6–B7 证明本机新生产产物的所测路径可运行，不代表公网 CDN、TLS、真实模型、实体设备或目标 VPS 已部署验收。所有未实现和外部未验项目仍按矩阵保留。

浏览器流程完成后，最后修正只读页脚的存储措辞；该最终修订由实际 App SSR 新用例和 335 项完整回归验证，没有重新声称浏览器已检查这句最终页脚。上方 B6–B7 使用的是该最后文案修订前的本轮生产构建；最终发布构建大小以自动执行记录为准。

