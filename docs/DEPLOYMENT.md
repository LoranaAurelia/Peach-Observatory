# 单机部署

桃枝观测室需要 Node.js 24、同源的 Node 后端和浏览器前端。默认 `config/server.json` 的 `aiEnabled` 为 `false`，普通模式无需 API 凭据。以下以 Linux 单机、宿主机 Caddy、建议域名 `observatory.xuetao.host` 为例；该域名没有自动配置 DNS 或证书，执行前确认或替换。Docker 和 systemd 二选一，不要同时占用 3000 端口。

服务器需要能拉取 npm 依赖；Docker 构建还需拉取 `node:24-bookworm-slim`。已构建的 `dist/` 仅包含前端，不能代替后端及其生产依赖。构建完成后，普通模式运行不需要访问 npm。无法联网的目标机可在可联网的相同目标平台构建 Docker 镜像，再用 `docker save` / `docker load` 转移；不要跨平台直接复制 `node_modules`。

公网域名的 DNS 应指向服务器，并允许 Caddy 使用 80/443。定位、摄像头、麦克风等浏览器能力要求安全上下文：公网使用 HTTPS；本机开发可用 localhost。普通的 `http://服务器IP` 不能完成这些权限实验。

## Node 项目面板

将完整源码包解压到项目目录，目录内应直接有 `package.json`、`config/`、`apps/` 和 `dist/`。目录原来叫 `AIRISUTEK-LoranaSee` 也可以继续使用，名称不决定运行行为。

| 面板项    | 设置                                                          |
| --------- | ------------------------------------------------------------- |
| 启动选项  | `start`，对应 `node --import tsx apps/server/src/main.ts`     |
| Node 版本 | 24.x                                                          |
| 包管理器  | npm，安装依赖；在项目终端执行 `npm ci` 可严格按 lockfile 安装 |
| 项目端口  | 3000（若已被占用，环境变量和反向代理一起改）                  |
| 运行用户  | 非 root 专用用户；面板使用 `www` 时需确认文件访问权限         |

项目根目录 `.env`：

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
AIRISU_ORIGIN=https://observatory.xuetao.host
```

将 origin 换成实际访问地址，不带末尾斜线。面板进程已有的同名环境变量优先于 `.env`；检查面板没有留下 `NODE_ENV=development` 或其他旧值。包内已有当前版本的 `dist/` 时，不必单独构建才能启动；自行修改源码后需 `npm run verify` 生成对应产物。不要选择 `dev` 作为公网启动项，也不要把一次性的 `build` 作为常驻服务。

运行账户须能读取项目文件、遍历父目录，并拥有 `runtime/` 目录。例如确认面板使用 `www:www` 后，在项目根目录运行：

```sh
install -d -o www -g www -m 0700 runtime
```

只给运行目录写权限，无需把整份源码改为 777。使用面板为实际网站域名配置有效 HTTPS，将整站（含 `/api/`）反代到 `http://127.0.0.1:3000`。同一项目只保留一个常驻实例；若面板已管理进程，不再同时安装下方 systemd 服务或启动 Compose。真实代理来源的确认及信任配置仍按本文后续步骤执行。

项目显示名称在 `config/branding.json` 修改，重启应用生效；域名仍通过 `AIRISU_ORIGIN` 和 DNS / HTTPS 独立设置。详见 [BRANDING.md](BRANDING.md)。

## AI 输出与推理预算

`config/server.json` 的 `reasoningEffort` 可填 `auto`、`none`、`low`、`medium`、`high`、`xhigh` 或 `max`，默认 `auto`；旧配置缺少该字段也按 `auto` 处理。模型名称仍由 `model` 配置或 `AIRISU_MODEL` 环境变量指定，环境变量优先。

| 配置                                                | 请求行为                                                    |
| --------------------------------------------------- | ----------------------------------------------------------- |
| `reasoningEffort: "auto"` 且模型严格为 `gpt-6-luna` | 请求 `reasoning.effort: "none"`，适合本项目的短篇结构化叙事 |
| `reasoningEffort: "auto"` 且使用其他模型名称        | 不发送 `reasoning`，保留服务商默认行为                      |
| 显式填写其他允许值                                  | 原样发送该推理强度；部署者须确认所选模型支持                |

OpenAI 的 [`gpt-6-luna` 文档](https://developers.openai.com/api/docs/models/gpt-6-luna)列出上述推理强度，并以 `medium` 为默认值。[推理模型指南](https://developers.openai.com/api/docs/guides/reasoning)说明 `max_output_tokens` 同时计算推理 token 和可见输出 token。因此此前不指定推理强度时，较小的输出上限可能在完整叙事 JSON 生成前耗尽；这与 API key 是否配置是两回事。

本版本不会自动增大 `maxOutputTokens` 或任何费用预算。现有 `3000` 上限会保留；若主动提高推理强度，要同时评估输出上限、`upstreamTimeoutMs` 和单阶段 / 会话 / 每日预算。更新后重启服务即可应用服务端配置。客户端会重试配置读取和原任务的只读状态查询，不会自动重发付费模型请求。AI 诊断与 90 秒等待配置见 [AI-DIAGNOSTICS.md](AI-DIAGNOSTICS.md)。

输出上限耗尽时，任务接口返回 `status: "failed"` 与 `errorCode: "AI_OUTPUT_LIMIT"`，访客会看到本章改用普通台词的说明；这类已知失败不会被混同为配置缺失，也不会自动重新提交。部署者可根据任务错误降低 `reasoningEffort`，或在既定预算内提高 `maxOutputTokens`。该原因会随任务记录保存，刷新和恢复不会重新扣费。

## 免费网络资料与多出口观察

`config/server.json` 的 `networkProviders` 只接受下面的固定 ID，不接受自定义查询 URL、API key 或付费回退。默认配置启用这 7 项能力；缺少该服务端字段时也使用这份列表。设置为 `[]` 可关闭这些外部 HTTP 查询；STUN 由 `webrtcStunUrls` 单独控制。这里只声明可用能力，页面会在网络观察开始前列出服务、接收数据和用途，访客明确同意后才执行。

| ID         | 执行位置与固定目标                                              | 用途                                                                                 |
| ---------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `ipquery`  | 本站后端 → `https://api.ipquery.io/{ip}?format=json`            | 将本次 HTTP 来源公网 IP 交给 IPQuery，查询 ASN、网络运营者、粗略地区和网络分类标记   |
| `route-cn` | 浏览器 → `https://test.ustc.edu.cn/backend/getIP.php?cors=true` | 中国科学技术大学校园网络内的大陆端点观察到的 IPv4 来源地址；只回显，不测速、不查归属 |
| `route-de` | 浏览器 → `https://de.ipapi.is/`                                 | 德国诊断端点观察到的来源地址                                                         |
| `route-us` | 浏览器 → `https://us.ipapi.is/`                                 | 美国诊断端点观察到的来源地址                                                         |
| `route-sg` | 浏览器 → `https://sg.ipapi.is/`                                 | 新加坡诊断端点观察到的来源地址                                                       |
| `echo-v4`  | 浏览器 → `https://api.ipify.org?format=json`                    | IPv4 专用回显地址                                                                    |
| `echo-v6`  | 浏览器 → `https://api6.ipify.org?format=json`                   | IPv6 专用回显地址                                                                    |

例如只保留网络资料查询和双栈回显，可填：

```json
"networkProviders": ["ipquery", "echo-v4", "echo-v6"]
```

调用者必须在 `/api/observe/network` 请求中明确传入本次同意的 `providers` ID 列表，并且它必须是服务端配置的子集。旧客户端只发送 `{"consent":true}` 时不会触发外部资料查询；缺少公开配置字段时，新客户端也不会自行假定外部能力已启用。IPQuery 只查询服务器实际接收的本次 HTTP 来源地址，不接受任意待查询 IP，也不接收 WebRTC 候选值。

[IPQuery API](https://ipquery.io/developers/api)无需密钥；已核对的文档未给出可依赖的固定数字额度。[ipapi.is 匿名接口](https://ipapi.is/free-tier.html)每个客户端 IP 每 UTC 日 30 次查询，三个区域观测点会消耗多次调用；共用出口的访客可能提前遇到限流。其匿名返回只提供网络归属及地区，不提供需要密钥的 VPN / 代理分类字段。[区域端点用途](https://ipapi.is/developers.html)是诊断，不能把端点所在国家当成访客所在地。[ipify](https://www.ipify.org/)提供免费 IPv4 / IPv6 回显；IPv6 请求失败只表示这次路径没有成功，不能据此确认设备没有 IPv6 能力。

[中国科学技术大学测速站](https://test.ustc.edu.cn/index.php)说明服务部署在该校网络空间安全学院；`route-cn` 仅调用其支持跨域的 IPv4 回显路径，不调用下载、上传、测速结果遥测或 ISP 查询。此处“中国大陆”描述探测目标，并不表示返回的来源 IP 属于中国。未公布固定免费额度，异常程序和频繁访问可能被临时封禁；请求失败不自动重试。大陆目标与海外目标返回不同的同族地址，可以支持按目标分流的推测，但不能仅凭差异确认使用了某一种代理规则。直接打开该站主页时可能自动运行测速，这与本项目的出口回显请求不同。

所有提供方的缺值、错误和限流都作为未知结果保留，不会自动购买服务或改用付费接口。网络分类是提供方的数据判断：未标记不证明没有代理，托管网络标记也不等于恶意或滥用。

生产 CSP 的 `connect-src` 由配置中的浏览器服务 ID 推导，只加入对应的固定 HTTPS origin，不加入服务端专用 IPQuery，也不使用通配符。修改 `networkProviders` 后重启应用；如果反向代理另设 CSP，也要保留这一精确允许列表，否则浏览器观测会被代理策略阻止。

## 可选 WebRTC 出口观察

`config/server.json` 的 `webrtcStunUrls` 默认提供 `stun:stun.l.google.com:19302`；旧服务端配置缺少该字段时也提供这一能力。页面会列出该端点，只有访客明确同意网络观察后才联系它，不会在页面加载时采集。显式设置 `[]` 可关闭 WebRTC 实验，旧公开配置缺少该字段时客户端仍按关闭处理。也可换成自己管理的 STUN 端点；字段最多接受 3 个 `stun:` / `stuns:` 地址，只允许主机名或 IP 和可选端口，不接受 TURN、账户密码、路径、查询参数或片段。

字面 IP 必须属于公网单播地址；私网、回环、链路本地和保留地址会被拒绝。`localhost`、单标签主机名、`.local`、`.localhost` 与 `.home.arpa` 也不允许。配置校验不做 DNS 查询，因此无法保证一个允许的域名最终始终解析到公网地址；部署者须使用可信、由自己管理或明确选定的 STUN 域名。

[WebRTC 官方入门示例](https://webrtc.org/getting-started/peer-connections)使用的 Google STUN 地址也是本项目默认值，不保证所有访客网络均可达：

```json
"webrtcStunUrls": ["stun:stun.l.google.com:19302"]
```

修改后重启服务。页面会在网络观察说明中列出实际配置的端点，访客明确同意后才发起这次 STUN 观察；目标服务会看到访客连向它的来源地址。此实验不调用摄像头或麦克风，也不建立媒体通话。候选地址仅留在当前页，不发送给 AI，不进入恢复记录或脱敏导出。

本次实现只比较可用的同协议族公网地址。HTTP 与 WebRTC 出口不同可以支持“网络路径分开”的推测，但不能单凭这一点证明代理泄漏；地址相同也不能证明没有代理。未取得候选值、只有内网地址或 mDNS 名称时会说明无法比较，不会伪造 WebRTC 地址的国家。来源 IP 的国家 / 时区可来自 `geoDatabasePath` 配置的本地 MMDB 或本次明确同意的 IPQuery 查询；STUN 本身不提供国家查询。

## Docker Compose

需要 Docker Engine 和 Compose v2。在源码根目录执行：

```sh
cp .env.example .env
chmod 600 .env
```

编辑 `.env`，设置 `AIRISU_ORIGIN=https://observatory.xuetao.host`，不带末尾斜线或路径。保持 `aiEnabled: false`。生产源校验在启动时执行。

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps
docker compose logs --tail=80 peach-observatory
curl -fsS http://127.0.0.1:3000/api/health
```

`compose.yaml` 仅将 3000 发布到宿主机 `127.0.0.1`；Caddy 需运行在宿主机。若把 Caddy 也放入容器，应另行配置专用网络和上游服务名，不能沿用模板中的 `127.0.0.1:3000`。配置目录以只读方式挂载；修改配置后执行 `docker compose restart peach-observatory`。修改环境变量则执行 `docker compose up -d --force-recreate peach-observatory`，仅 `restart` 不会刷新容器环境。

Dockerfile 执行依赖安装和生产构建，不自动执行完整测试。更新上线前应在 Node.js 24 构建环境对对应源码运行 `npm ci && npm run verify`。

## Node.js 24 + systemd

本节用户创建命令适用于 Debian / Ubuntu。将源码放到 `/opt/peach-observatory`，由部署账户在该目录安装并验证；服务账户只需读取源码、依赖和配置。

```sh
cd /opt/peach-observatory
node --version
npm ci
npm run verify
npm prune --omit=dev
getent passwd peach-observatory || sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin peach-observatory
sudo install -o root -g peach-observatory -m 0640 /dev/null /etc/peach-observatory.env
sudoedit /etc/peach-observatory.env
```

上面的 `install` 仅用于首次创建，不要在更新时覆盖已有环境文件。文件内容：

```dotenv
AIRISU_ORIGIN=https://observatory.xuetao.host
PORT=3000
```

确认部署目录对 `peach-observatory` 可读且可遍历。模板将监听地址固定为 `127.0.0.1`。用 `command -v node` 确认 Node 24 的绝对路径；如不是 `/usr/bin/node`，修改 `deploy/peach-observatory.service` 的 `ExecStart`。不要使用位于个人 home 目录的 Node 安装，模板启用了 `ProtectHome=true`。

```sh
sudo install -m 0644 deploy/peach-observatory.service /etc/systemd/system/peach-observatory.service
sudo systemctl daemon-reload
sudo systemctl enable --now peach-observatory
sudo systemctl status peach-observatory --no-pager
sudo journalctl -u peach-observatory -n 80 --no-pager
curl -fsS http://127.0.0.1:3000/api/health
```

更改源码、配置或 `/etc/peach-observatory.env` 后执行 `sudo systemctl restart peach-observatory`；更改 unit 或 drop-in 后先执行 `sudo systemctl daemon-reload`。

## Caddy 和代理来源

安装并启动 Caddy 后，将 `deploy/Caddyfile` 的站点块合并到 `/etc/caddy/Caddyfile`，替换域名；不要覆盖服务器上已有的其他站点。该模板未启用访问日志。

```sh
sudo caddy validate --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
curl -fsS https://observatory.xuetao.host/api/health
curl -fsS https://observatory.xuetao.host/api/config
```

预期健康状态为 `ok`，默认公开配置包含 `networkAvailable: true`、`aiEnabled: false`，并列出 `networkProviders`。浏览器打开该 HTTPS 地址，完成普通流程并分别检查跳过权限、主动授权、结束和导出。缺少可选 MMDB 不影响启动；本地数据库和明确授权的外部资料查询都没有取得地区时，地理推测会保留未知。

`config/security.json` 的 `trustedProxies` 默认是空数组，此时不采信转发头。必须确认应用看到的实际代理地址，再填写精确 IP。Docker 场景下它可能是桥接网关，不能直接假定为 `127.0.0.1`。查看当前网络的网关候选值：

```sh
docker inspect "$(docker compose ps -q peach-observatory)" --format '{{range .NetworkSettings.Networks}}{{.Gateway}}{{"\n"}}{{end}}'
```

保持 `trustedProxies: []`，经正式的 Caddy HTTPS 入口发起一次已同意的网络观察：

```sh
curl --fail-with-body https://observatory.xuetao.host/api/observe/network \
  -H 'Origin: https://observatory.xuetao.host' \
  -H 'Content-Type: application/json' \
  --data '{"consent":true}'
```

返回的 `ip` 此时是应用连接对端。将这一实际代理地址填入 `trustedProxies`，例如 `["127.0.0.1"]` 仅适用于确实观察到该地址的部署。重启应用后，从外部设备重试，确认返回的是访客出口地址。也可加上 `-H 'X-Forwarded-For: 192.0.2.123'` 重试，确认访客不能伪造这个地址。不要信任所有地址或整个不受控网络。Docker 网络重建后要重新确认网关和连接对端；若还经过 CDN 或多层代理，需要另外限定每一层的可信来源。

## HTTP 接收与空闲超时

0.11.3 起，`config/security.json` 提供以下两项；旧配置省略时也采用这些默认值。合并到已有配置，不要覆盖其他安全字段：

```json
{
  "httpRequestTimeoutMs": 30000,
  "httpConnectionTimeoutMs": 10000
}
```

第一项限制 Node 接收完整请求的时长，第二项限制连接无数据活动的时长；合法范围均为 1000–120000 ms。请求头接收上限取 10 秒与请求总限值的较小值，keep-alive 空闲上限取 5 秒与连接空闲限值的较小值。Node 每秒扫描接收截止，可能有调度延迟，不保证精确到毫秒关闭。参数修改后重启应用，再核对健康接口及正常网络观察。

这些限制针对到达 Node 的连接，不代替 CDN / Caddy 自身的请求接收、连接数和速率限制。AI 采用创建后台任务后单独轮询；请求接收超时不是模型计算超时，模型仍由 `upstreamTimeoutMs`、会话期限和预算约束。本轮在隔离本机用 1 秒配置验证了静默请求体、持续滴入请求体 / 请求头及超时响应，同时验证较长后台 AI 作业仍可轮询成功；公网入口的相同边界仍须部署后验证。

## 临时存储与跨重启配额

默认 Compose 的 `/app/runtime` 是 tmpfs；systemd 模板使用 `/run/peach-observatory`。容器停止/重建或服务停止/重启会丢失临时会话、恢复结果、Cookie/IP 配额及全站费用账本。浏览器原有恢复凭据不能恢复已经丢失的服务器结果。对启用 AI 的公开服务，反复重启可能重新放开已消耗的额度；部署前必须决定是否需要跨重启保留配额。

需要持久化时，选择其一：

- Docker：移除 `/app/runtime` 的 `tmpfs` 项，改为专用命名卷或宿主机目录挂载到 `/app/runtime`。目录必须由容器 UID/GID `1000:1000` 访问，权限设为 `0700`，数据库不能放在只读配置目录。
- systemd：用 drop-in 设置 `StateDirectory=peach-observatory`、`StateDirectoryMode=0700`、`Environment=AIRISU_DATABASE=/var/lib/peach-observatory/session.sqlite` 和 `ReadWritePaths=/var/lib/peach-observatory`，然后 reload / restart。

持久化会同时保留临时结果，并非只保留配额。应用运行时按绝对期限清理，启动时先清除过期行；进程停止期间不会执行删除。因此必须设置独立的停机清理策略，排除数据库目录的备份、快照、请求体日志和错误上报，不把“下次启动清理”宣传为严格到点物理擦除。当前 SQLite 版本仅支持单实例；详见 [PRIVACY.md](PRIVACY.md)。

## 更新与回滚

0.12.0 的新模板使用服务名、系统账户和目录 `peach-observatory`。已有 `airisutek` 部署可以保留旧服务名、账户和路径，只更新其指向的源码并补充 `config/branding.json`；不要在旧服务仍运行时再启动新模板，避免端口和临时数据库冲突。环境变量仍使用 `AIRISU_*`。升级时将已有服务端配置与新字段合并，保留原预算、密钥、可信代理和期限设置，不要用包内默认文件直接覆盖。若确需迁移服务 / 目录，先停止原服务、确认数据库和权限策略，再启用新服务；默认临时存储会丢失正在进行的会话与配额。

更新前保存上一版源码、lockfile、构建产物和配置。若使用 Docker，先为当前运行镜像保留标签：

```sh
docker image tag "$(docker inspect --format '{{.Image}}' "$(docker compose ps -q peach-observatory)")" peach-observatory:before-update
```

验证新版本后按对应方式重建/重启，并重复本机和 HTTPS 健康检查。Docker 回滚时恢复上一版配置，创建 `compose.rollback.yaml`：

```yaml
services:
  peach-observatory:
    image: peach-observatory:before-update
    pull_policy: never
```

```sh
docker compose -f compose.yaml -f compose.rollback.yaml up -d --no-build peach-observatory
```

systemd 回滚时停止服务，恢复上一版完整目录（包含其 `node_modules`、`dist` 和配置），再启动服务并检查健康状态。持久化数据库须先确认目标版本兼容当前 schema；不要用旧备份恢复已到期的访客结果。默认临时存储的更新和回滚都会使正在进行的服务端会话失效。

本文提供部署操作，不代表目标服务器已部署或完成真实域名、证书和浏览器权限验收。

## 0.16.5 的 AI 章节与容量

完整流程最多有七个常规 AI 任务：本地、网络、三项权限、权限小结、最终报告。画像与推流和最终报告一起生成，切换步骤不新增调用；重新实验某项权限会使用新观测单独生成。

累计更新覆盖后运行 `npm run upgrade:0.16.5`。该命令备份 `config/server.json`，只把旧默认 `maxCalls: 5` 调整为 8、`maxOutputTokens: 2200` 调整为 4096；自定义值、价格、单阶段/会话/每日费用预算都保持原样。随后构建并重启。费用预算仍可能先于调用数触顶，按部署者自己的预算配置处理，程序不会自动加钱或重试。
