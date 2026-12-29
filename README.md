# 桃枝观测室 · Peach Observatory

雪桃 / Lorana Aurelia 在鸢尾兰终端里陪访客看一遍，打开网页时，浏览器已经告诉了网站哪些事。普通模式在本机逐章解读，访客随时可以查原值、纠正推测或结束。AI 解读、网络观察与设备实验分别征求同意。

**当前版本 0.18.1**　英文正文和标题中的弯引号改用同一套 Noto 字体的比例字形，修复 `You’ve`、`What’s` 等词内的空白。中文排版和终端等宽区域保持原样。首页右上角可切换语言，英文直达地址为 `/?lang=en`。

从 0.18.0 升级时，备份本地修改，把 0.18.1 增量包解压到项目根目录，仅把 `config/public.json` 的 `version` 改为 `0.18.1`。执行 `npm run build` 后按原方式重启。依赖和数据库不变。若缓存了入口 HTML，请刷新缓存。回退时恢复旧代码、构建产物与版本号。更早版本请先阅读 [0.18.0 升级说明](docs/UPGRADING-v0.18.0.md)。

使用 Svelte 5、TypeScript、Vite、Node.js 24、Fastify 和 SQLite。项目名与终端名分别配置。普通模式可独立运行。AI 模式只根据允许发送的摘要生成带引用的报告，生成失败时回到普通解读。

0.13.2 的权限重算、保存竞态、AI 超时与数量对应等修复及当时的 662 项验证，见 [LOGIC-AUDIT-v0.13.2.md](docs/LOGIC-AUDIT-v0.13.2.md)。

0.13.1 已完成角色口吻、文案真实性与阅读状态审读，修复 AI 启用失败静默回退；当时的实际文本审读方法与产物见 [COPY-AUDIT-v0.13.1.md](docs/COPY-AUDIT-v0.13.1.md)。

0.13.0 已加入分级推断、位置与网络出口对照、WebRTC / 多目的地 / 双栈观察、设备权限分析及营销标签模拟，移动端标志使用矢量几何。名称与 title 由 `config/branding.json` 配置。分析实现见 [INFERENCE-ENGINE.md](docs/INFERENCE-ENGINE.md)，服务商说明见 [NETWORK-PROVIDERS.md](docs/NETWORK-PROVIDERS.md)，其历史验证见 [QA-v0.13.0.md](docs/QA-v0.13.0.md)。

0.11.3 的全量审计逐条核对 SPEC 的 A01–A46，修复导出摘要、恢复 / 清理竞态、DETAIL 切换与首击、观测边界、AI 台词校验和 HTTP 接收超时。`npm run verify` **335 / 335 项通过**，Svelte 零错误 / 零警告，TypeScript、边界检查和生产构建通过；离线子集另跑 **17 / 17 项通过**，不重复计数。Chromium 实际完成普通流程、三项 HTTP 权限受限、双标签接管、恢复与结束；下载 JSON 已解析检查，指定九视口的所测页面均无横向溢出。

实现、受控测试、真实浏览器、外部待验和未实现项分别列于 [FULL-QA-v0.11.3.md](docs/FULL-QA-v0.11.3.md)。新生产构建与隔离模拟 CDN 前置也已走通所测路径；实际设备授权、付费模型、目标 VPS / Docker / 公网 CDN 与完整屏幕阅读器验收仍未完成，reducer 架构、多语言 fallback、完整版本迁移和逐范围政策重同意也仍有规格缺口。依赖未随包分发，目标服务器需安装；这不是完整 v1 验收或线上部署完成的声明。历史记录见 [ACCEPTANCE.md](docs/ACCEPTANCE.md)，既有安全修复与条件见 [0.11.0 安全审计](docs/SECURITY-AUDIT-v0.11.0.md)。

## 运行

安装 Node.js 24，在本目录执行：

```sh
npm ci
npm run verify
npm start
```

`verify` 会检查导入边界、类型、测试并生成前端产物。打开 **http://localhost:3000**。使用 localhost 或 HTTPS 才能体验受安全上下文限制的接口；普通 HTTP 域名上的部分摘要和设备接口可能不可用。

开发：`npm run dev`。仅构建：`npm run build`。依赖尚未安装时可运行 `npm run test:offline`，仅检查 Node.js 原生可执行的 SQLite 与阅读锚逻辑；规则引擎已依赖网络解析和配置库，需安装依赖后通过完整 `npm run verify` 检查。离线子集不能替代完整验证。

首次启动不需要模型密钥，也不调用模型。`node_modules` 不随包分发。GitHub Actions 中已加入相同的完整验证流程；`npm run release` 仅在验证和构建成功后打包发布文件。

## 功能与近期修订

- 新增同域名 CDN 反代：仅实际存在的内容哈希资产公开缓存，API / HTML / 错误默认禁止缓存；支持回源 token、可信代理链及实际 CDN 处理方披露。
- 修复模型请求重定向越过接收方边界、SQLite 文件权限和开发服任意 Host 放行；收紧容器源码写权限。0.11.3 重新运行在线依赖审计，生产依赖为 0 条已知漏洞；全部依赖的 2 条 low 包条目属于同一个无修复版本的 deepmerge 构建依赖公告，条件与剩余风险见本轮全量核对报告。
- ANSI Shadow 标志由字体无关的矢量网格呈现；原始结果与分析之间增加阅读确认，正文分小段显示，技术结论卡主动展开，快速模式也不会越过确认门。
- 真实浏览器观测包含声明、显示、语言、图形、媒体能力、隐私与小规模指纹演示。缺失、限制和证据不足不会自动变成 mismatch。
- 结论区分未知、冲突、可能、较可能、有条件高可信和直接观测，保存证据引用、成立条件与反证。恢复时失去依据的结论降级或重算，不把语言时区升级成真实位置。
- 单独授权网络观察：Node 返回入口来源与可选本地 MMDB；默认配置可在逐项披露后查询中国科大大陆回显、免费 IPQuery、ipapi.is 区域端点、ipify 双栈与 Google STUN。服务商、地区目的地和实际出口分别显示；未同意时不发这些请求，配置空数组可关闭。
- 定位、摄像头、麦克风分别确认。定位直接显示坐标；单独选择查地名时，浏览器将实时坐标送给已披露的免费 BigDataCloud 服务，展示返回的城市、区县或片区。精度不足不当作实际住址；恢复、默认导出与 AI 不保留坐标和地名。媒体实验解释实际协商参数，不拍照或录音；结果确认后才继续。
- IndexedDB 恢复询问、绝对到期、多标签租约与撤销标记；本版修补接管时读取最新快照、保存顺序及恢复阶段引用。
- AI 阶段覆盖本地、网络、定位、相机、麦克风、权限小结和最终报告；画像与推流和最终报告使用同一次生成。按服务端剩余期限等候，断线后只续查原任务；找回成功结果会修复临时普通正文。明确失败显示简短回退提示，具体诊断只写服务端控制台；真正无法确认时保留任务引用，不自动重发付费请求。
- 结束时尝试删除本地恢复进度与本站临时 AI 结果，逐项显示已删除、未创建或未确认，失败可重试；本页仍可回看并导出脱敏 JSON。配额记录独立按期限保留。
- 本轮继续修补异步启动 / 恢复与多标签所有权、AI 续验绑定、后台演出时钟、手动阅读滚动和遮盖版复制；后端停止时，普通报告仍可完成并清理本机进度。
- 缺失值、权限失败、恢复省略值和 AI 回退按实际状态说明；配置为非整分钟的额度窗口也显示精确时长。
- 请求中断保留已尝试状态；恢复后的摘要按可读值及当前规则重算，旧 AI 快照不能证明未发送。清理失败时清空前后保留提醒，重试不抹掉已经确认删除的证据；到期失效、物理删除、服务端配额与匿名 Cookie 分开说明。

具体修改见 [CHANGELOG.md](docs/CHANGELOG.md)。自动测试使用模拟浏览器接口与模型适配器，不能替代真机权限、真实模型和目标 VPS 验证。

## 部署到 VPS

正式运行方式为单机 Node / VPS，同源 `/api`，不依赖 Workers、D1 或 R2。交付包不代表已有在线地址已更新；仅上传 `dist/` 的静态托管不能承载当前 Node 后端和 AI 功能。

提供 `Dockerfile`、`compose.yaml`、`deploy/Caddyfile` 和 systemd 示例。推荐 HTTPS + Caddy，端口 3000 仅对本机或反向代理可达。完整操作、健康检查和回滚步骤见 [DEPLOYMENT.md](docs/DEPLOYMENT.md)。需要 CDN 时使用 [CDN.md](docs/CDN.md) 和 `deploy/Caddyfile.cdn`：CDN、页面、Worker 与 API 保持同一域名，不依赖 CDN Workers，也不引入另一个静态资源域。

```sh
cp .env.example .env
# 在 .env 写入 AIRISU_ORIGIN=https://observatory.xuetao.host
# 这是建议域名，须自行配置 DNS、HTTPS；可换成其他实际域名
# 在 config/security.json trustedProxies 填入实际反向代理的精确 IP/CIDR
# Docker 场景需确认宿主机到容器的源地址，不信任所有代理。
docker compose up --build -d
```

生产模式必须设置 `AIRISU_ORIGIN`。配置只接受无路径、凭据、查询串和片段的 HTTP(S) origin；代理信任仅允许明确 IP / 非零 CIDR。反向代理须覆盖转发头并禁止客户端直达应用；未配置可信代理时，返回应用直接连接的 IP。应用不会把反代到源站的连接包装成访客 TLS 握手。

默认 Compose 用 tmpfs 保存临时会话，容器停止即丢失恢复结果和配额。若需要跨重启配额，可改用受控持久卷并执行 [隐私部署说明](docs/PRIVACY.md) 的清理和备份排除策略。服务启动时会清理过期行，并将未完成作业标为 `uncertain`；不会因为重启自动重发模型调用。

本地粗略地理 / ASN：将合法取得的 City 或 ASN `.mmdb` 文件放在服务可读目录，设置 `config/server.json` 的 `geoDatabasePath`，容器只读挂载。缺少数据库或记录显示 unavailable，不下载数据库、不向第三方上传 IP。数据库内容和许可不随源码分发。另行同意并启用的 IPQuery 会收到本次 HTTP 来源 IP；此说明仅针对本地 MMDB 本身。

## 启用 AI

AI 默认关闭；完整普通模式不依赖 AI。

1. 在 `.env` 配置 `OPENAI_API_KEY`、`AIRISU_MODEL` 和至少 32 字符的随机 `AIRISU_HMAC_SECRET`。秘密只放服务器环境，不提交 Git。需要轮换时可短期保留 `AIRISU_PREVIOUS_HMAC_SECRET`，覆盖尚未到期的配额键。
2. 在 `config/server.json` 填实际模型的输入 / 输出每百万 token 单价、每日预算、单阶段和单会话预算，最后设置 `aiEnabled: true`，或在 `.env` 设置 `AIRISU_AI_ENABLED=true`。单位 USD；缺失价格、预算或密钥会拒绝启用。
3. 保持 `requiredForAi: true`。ALTCHA 自托管工作量证明、Cookie / IP 配额和全站预算共同准入；PoW 只是计算门槛，不是强真人认证。
4. `reasoningEffort: "auto"` 对 `gpt-6-luna` 发送 `none`，为可见正文保留输出额度；其他型号不自动覆盖供应商默认值。可按部署文档显式设置。旧进度未同意本版扩大的摘要范围时，后续转普通模式，不自动继续发送。
5. HTTPS 页面进入 AI 模式后单独同意数据处理说明。当前生成目标固定为 `https://api.openai.com/v1/responses`，可经配置的 HTTP(S) / SOCKS5 代理连接；不支持自定义兼容 API 地址、DeepSeek 或静默供应商切换。未来新增接收方必须同时添加适配器、声明与政策版本处理。

启动会执行模型查询并将结果写入服务端控制台；`npm run ai:check` 可手动复查。该查询验证连接、认证和模型读取，不代表真实生成一定成功。代理通过 `AIRISU_AI_PROXY_URL`、`AIRISU_AI_PROXY_USERNAME`、`AIRISU_AI_PROXY_PASSWORD` 配置，认证和排障示例见 [本版升级说明](docs/UPGRADING-v0.16.0.md)。

如果 CDN 终止 TLS，须在 `config/security.json` 的 `deliveryProvider` 声明实际处理方和 HTTPS 政策链接；它会接触连接信息、本站 Cookie 与经过它的 API 请求 / 响应。更换接收方时更新 `policyVersion`，不能把模型摘要脱敏说成 CDN 看不到网络元数据。

每次调查默认每滚动一小时一次，窗口来自配置；清理报告、恢复和续验不会重置额度。模型无工具权限，无任意提示词接口。发送给模型的摘要按字段白名单构造，不包含完整 IP、精确坐标、设备标识、指纹摘要或媒体内容。上游请求使用 `store: false`，但本站清理不能替代供应商留存政策。

**真实付费模型尚未联调。** 原始观测和规则仍由程序生成；AI 的句式、措辞和推断不做在线正则校验；引用可为空，填写时必须有效。结构检查不能保证完全没有幻觉。公开启用前，用低额预算验证真实模型的输出格式、口吻、超时、断连恢复和预算熔断。

## 调整与维护

| 目录                                   | 职责                                                      |
| -------------------------------------- | --------------------------------------------------------- |
| `content/locales/zh-CN/`、`content/locales/en/` | 台词、变体、授权、错误、帮助、清理、界面文案              |
| `content/scenes/`、`content/commands/` | 章节顺序、观测字段、展示命令                              |
| `server-content/prompts/`              | 系统约束、语言风格、各阶段任务                            |
| `config/branding.json`                 | 项目 / 终端名称、网页标题与描述、终端标志和导出文件名前缀 |
| `config/` 其他文件                     | 前端节奏、后端预算、期限和反滥用配置                      |
| `packages/probes/`                     | 浏览器观测与权限实验                                      |
| `packages/rules/`                      | 有证据引用、条件和反证的分级判断                          |
| `packages/network/`                    | 公共服务商登记、来源匹配、地址与响应归一化                |
| `packages/story/`                      | 模板合成、AI 摘要、存档与导出脱敏                         |
| `apps/web/src/`                        | 会话、播放器、滚动、恢复与 Svelte 组件                    |
| `apps/server/src/`                     | 同源 API、准入、额度、临时数据库、模型调用                |
| `tests/`                               | 安全、恢复、竞态、内容和配置契约测试                      |
| `scripts/`                             | 导入边界检查、局部离线测试加载器、验证后打包              |

修改 `config/branding.json` 后，Node 部署重启应用即可；纯静态预览需要重新构建。修改其他前端内容或 `config/public.json` 后重新构建，服务端配置按部署文档重启生效。服务端提示词与私有配置不得导入前端，边界检查已进入 CI。界面支持简体中文和英文。默认语言由 `config/public.json` 的 `locale` 选择，支持 `zh-CN` 和 `en`。访客可在首页或恢复页切换，也可用 `?lang=en` 或 `?lang=zh-CN` 指定。

完整验收、未验证范围与后续步骤见 [ACCEPTANCE.md](docs/ACCEPTANCE.md)，数据生命周期见 [PRIVACY.md](docs/PRIVACY.md)。
