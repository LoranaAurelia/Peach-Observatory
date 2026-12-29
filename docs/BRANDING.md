# 项目名称、终端名称与域名

默认项目名是 **桃枝观测室 / Peach Observatory**，终端名是 **AirisuTek**。项目承载浏览器隐私观察故事；AirisuTek 是故事使用的鸢尾兰终端。页面标题、页眉、帮助说明和报告标识使用项目身份，终端标志与命令环境保留终端身份。

显示名称集中在 `config/branding.json`。这是公开配置，会进入网页和 `/api/config`，不要填写密钥、内部地址或私人信息。文件须为合法 JSON；字段类型、长度和格式由应用校验，无效配置会阻止服务启动。

| 字段 | 默认值 / 用途 |
| --- | --- |
| `projectName` | `桃枝观测室`：项目显示名称、帮助中的项目名与导出报告标识 |
| `projectSubtitle` | `PEACH OBSERVATORY`：项目副标题 |
| `pageTitle` | `桃枝观测室 · AirisuTek`：浏览器标签页与 HTML title |
| `description` | 网页 description 元描述 |
| `terminalName` | `AirisuTek`：终端显示名称 |
| `terminalCaption` | `鸢尾兰终端`：终端说明 |
| `terminalLogo` | `AIRISUTEK`：大字终端标志的文字 |
| `terminalLogoLines` | `["AIRISU", "TEK"]`：窄屏终端标志的分行文本 |
| `terminalHost` | `airisutek`：界面模拟命令提示符中的主机名；不是真实服务器地址 |
| `reportFilePrefix` | `peach-observatory`：下载报告的文件名前缀，例如 `peach-observatory-2026-11-06.json` |

`terminalHost` 与 `reportFilePrefix` 使用小写英文字母、数字和中间连字符；它们不能填中文、空格、斜线或完整 URL。其他显示名称可以使用中文。FIGlet 字体不能呈现的终端标志文字会以普通文字显示，避免丢掉中文名称。

修改其中的名称不会自动修改其他独立字段：例如改项目名时，可以同时设置自己想要的 `pageTitle` 和副标题；改终端标志时，同时调整窄屏分行。保持文本简洁，可减少窄屏换行。其余章节标题、按钮、角色称呼和剧本文字仍在 `content/locales/zh-CN/` 的对应 JSON 中维护，不需要到组件里寻找文字。

## 生效方式

- **Node / 面板部署**：修改 `config/branding.json` 后重启项目，重新打开或刷新网页。不需要为单纯名称修改重新运行 Vite 构建。
- **Docker Compose**：配置目录已只读挂载到容器。修改宿主机文件后执行 `docker compose restart peach-observatory`；已有旧服务名的部署用其实际服务名。更改环境变量则需按部署说明重新创建容器。
- **仅静态预览**：没有 Node 在返回 HTML 时应用最新配置，需要 `npm run build` 后重新发布 `dist/`。静态预览不提供完整 Node API 或 AI 功能。

Node 返回的初始 HTML 与公开运行配置使用同一份已校验名称配置，页面加载前的 title / description 也更新。网页已经打开时不会持续轮询名称变化，重启服务后刷新页面才取得新版。CDN 应遵守 HTML 和 `/api/config` 的 `no-store`，不要将旧标题长期缓存。

## 域名独立设置

建议域名为 **`observatory.xuetao.host`**。这只是交付示例，没有创建 DNS 记录、申请证书或证明该地址已经部署。

正式部署需分别完成：

1. 将实际网站域名的 DNS 指向相应服务器或 CDN。
2. 为该域名配置有效 HTTPS，整站反代到 Node，包括 `/api/`。
3. 在应用 `.env` 或服务环境中设置 `AIRISU_ORIGIN=https://observatory.xuetao.host`，替换成真实地址，不带末尾斜线或路径。

`pageTitle`、`terminalHost` 和目录名都不负责 DNS、证书或请求来源校验；修改这些显示字段不会替代 `AIRISU_ORIGIN`。同一个服务已有面板环境变量时，检查其值没有覆盖 `.env`。详细步骤见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 从 AIRISUTEK 包升级

0.12.0 的 npm 包名为 `peach-observatory`，新源码包顶层目录为 `Peach-Observatory`，新 Compose / systemd 模板使用 `peach-observatory`。现有部署目录可以继续叫 `/Backends/AIRISUTEK-LoranaSee` 或 `/opt/airisutek`，无需为了显示改名迁移目录或删除记录；面板选择包含 `package.json` 的实际目录，并继续使用 `start`。

更新代码时补充 `config/branding.json`，合并已有配置，不要覆盖已配置的密钥、预算、代理信任和数据目录。原服务名、账户和存储路径可以保留；不要同时启动旧服务与新模板。

`AIRISU_*` 环境变量、`X-Airisu-Origin-Token`、现有 Cookie、IndexedDB / BroadcastChannel 标识和用于测量的固定 Canvas / 字体样本保留兼容名称。它们不是项目标题，保留可避免恢复、配额和探测输入随显示改名变化。历史规格、审计和测试日志保留当时的 AIRISUTEK 名称与版本，作为对应版本的记录。

名称变更本身不会迁移浏览器存储。若同时换域名，新旧 origin 相互隔离，旧域名的 Cookie 和恢复记录不会自动转移到新域名；不要因此声称旧记录已删除。
