# 同源 CDN 部署

本版支持 `浏览器 → CDN → Caddy → Node`。公开页面、版本化静态资源、Worker 和 `/api` 使用同一个 HTTPS 域名；Node 后端仍在自己的服务器运行，不需要 CDN Workers。没有接入 CDN 时沿用 [DEPLOYMENT.md](DEPLOYMENT.md) 和 `deploy/Caddyfile`。本次没有替你创建 CDN 服务、修改 DNS 或部署公网域名。

这里的 CDN 支持是源站缓存策略、受控代理链和可选回源认证。它不是将 JS、字体或验证 Worker 改成另一个资源域名；现有同源 CSP、Cookie 和授权边界继续成立。

接入时还需在 `config/security.json` 填写实际处理方：

```json
{
  "deliveryProvider": {
    "name": "实际 CDN 名称",
    "policyUrl": "https://cdn.example.com/privacy"
  }
}
```

这是待替换的局部示例；将字段合并到现有配置，政策链接必须是实际 HTTPS 页面。未使用 CDN 时保持 `null`。此信息会经公开配置显示在帮助和网络 / AI 授权说明；更换处理方时同时更新服务端 `policyVersion` 并重新部署，不能沿用旧接收方的授权。`deliveryProvider` 是披露配置，`originAuthRequired` 是独立的访问控制开关，二者不能互相替代。

## 缓存边界

应用默认返回 `Cache-Control: no-store`、`CDN-Cache-Control: no-store` 和 `Cloudflare-CDN-Cache-Control: no-store`。只有实际存在、成功返回的 `dist/assets/` 内容哈希资源可公开缓存一年并标记 `immutable`。错误响应和缺失资源不得缓存，也不会把找不到的 JS / Worker 退回 HTML。

| 请求 | CDN 设置 | 原因 |
| --- | --- | --- |
| `/assets/` 下真实、带内容哈希的 JS / CSS / Worker / 字体 / 图片 | 遵守源站缓存头，仅缓存成功 GET / HEAD | 内容不会因访客、Cookie 或授权状态而不同 |
| `/api`、`/api/*`，包含 config / health / challenge / session / jobs / network | 绕过缓存、TTL 0；转发原方法、请求体、必要头及 Cookie | 防止跨访客复用响应、挑战、会话与额度状态 |
| `/`、`/index.html`、SPA 页面、无哈希文件、404 / 403 / 5xx | 绕过缓存；尊重 `no-store` | 避免旧入口、错误页和认证失败被长期缓存 |

不要配置整站“Cache Everything”、强制 Edge TTL 或按扩展名无条件缓存；不要剥离 `Set-Cookie` 后继续缓存。不要缓存带 `Authorization` 的请求或任何带 `Set-Cookie` 的响应。API 缓存关闭后也不要合并并发回源请求。CDN 管理面可以覆写源站头，代码无法替你阻止这种配置。

保留完整 URL 路径，不把 `/api/...` 改写为静态文件；缓存键必须包含正确主机名和路径。不要对 API 忽略查询串、丢弃 Cookie、改写 Origin / Sec-Fetch-*，也不要把 JSON API 的错误改造成 200 HTML 页面。CDN 的 HTML / JS 改写、脚本注入、自动统计和额外指纹挑战默认关闭，避免破坏 CSP、验证 Worker 或既有同意流程。

## 真实来源 IP 与代理链

在应用 `config/security.json` 的 `trustedProxies` 中只填写它实际连接的 Caddy 地址。宿主机 Node 一般是 `127.0.0.1` / `::1`；Docker 下需按 [部署说明](DEPLOYMENT.md#caddy-和代理来源) 核对实际桥接源地址，不能直接照抄。Node 的 3000 端口仅本机或专用代理网络可达。

CDN 外侧的信任由 Caddy 处理：

1. 从所用 CDN 的官方资料取得**回源出口** IPv4 / IPv6 CIDR，并维护更新。不要使用任意云厂商的整个公网地址空间，也不要使用 `private_ranges` 或零前缀。
2. 使用 [Caddyfile.cdn](../deploy/Caddyfile.cdn)，替换公开域名，并将 `AIRISU_CDN_RANGES` 设置到 **Caddy 服务自己的环境**。多个 CIDR 用空格分隔；这不是 Node 的 `.env` 设置。
3. Caddy 仅接受这些网络的连接，按从右至左的可信链解析 `X-Forwarded-For`，将一个规范化后的 `X-Forwarded-For` 发送给 Node；冗余的第三方 IP 头会被剔除。
4. CDN 必须追加实际连接来源或覆盖成经验证的访客 IP，不能原样相信访客自行提交的 XFF。若 CDN 使用其他头，先按其官方说明在可信边界转换，并重新验证伪造头测试；不要在 Node 里无条件采用 `CF-Connecting-IP`、`True-Client-IP` 等头。

Caddy 配置示例要求 2.8 或更新版本。环境没有填写 CIDR 时不要继续启动；示例没有内置会随时间变化的厂商地址清单。合并到现有 Caddy 配置时合并唯一的顶层全局块，不要覆盖其他站点。官方 Caddy 文档说明了 [可信代理、严格解析和 client IP](https://caddyserver.com/docs/caddyfile/options#trusted-proxies)，以及 [代理头的覆盖规则](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#headers)。

部署前在 Caddy 的实际服务环境中运行：

```sh
caddy version
caddy adapt --config /etc/caddy/Caddyfile --adapter caddyfile --validate
```

随后按你的服务管理方式重新加载 Caddy。不要只在交互终端设置环境后假定 systemd 的 Caddy 服务也获得了同样变量。模板的 IP 限制针对真实连接对端；如果 Caddy 前还有负载均衡器，必须重新设计和验证该链，不能把负载均衡器加入白名单后就认为 CDN 边界仍然成立。

应用展示的协议仍是最后一跳到 Node 的观测，不会把 CDN 到源站的 TLS / HTTP 版本伪装成浏览器到 CDN 的握手。CDN 的伪 IPv4、隐私代理或上游代理也可能影响地址含义；它仍然不是访客的精确位置或唯一身份。

## 回源认证

仅限制 CDN 出口 IP 不等于只允许**你的** CDN 配置：同一网络可能承载其他客户。建议同时启用应用的回源认证，或使用供应商支持且绑定你的站点的 mTLS / 私有隧道。

应用配置：

```json
{
  "originAuthRequired": true
}
```

将该字段合并到 `config/security.json`，不要用这段局部对象覆盖整个文件。在 Node 的 `.env`（Compose）或 `/etc/peach-observatory.env`（systemd）中设置 `AIRISU_ORIGIN_TOKEN`：使用随机生成的 32–256 字符安全 ASCII 值，例如 32 随机字节的十六进制编码。它与 `AIRISU_HMAC_SECRET`、模型 API 密钥完全独立；不要复用，也不要放进前端、URL、仓库、截图或日志。

在 CDN 的回源请求设置中，将 `X-Airisu-Origin-Token` **覆盖为该秘密值**，不能只在访客未提交该头时才添加。应用会校验它；错误或缺失返回不可缓存的 403，启用认证但没有合法秘密值会拒绝启动。所有页面、静态资源及 API 都受此检查约束；只有原始 socket 为 loopback 的 `GET` / `HEAD /api/health` 为无访客信息的本机探活保留例外。

**Caddy 不得无条件注入这个值。** 模板只透传来自 CDN 的头，否则任何直达 Caddy 的请求都会自动获得回源凭据。CDN 到 Caddy 使用 HTTPS 并校验证书；不能为方便接通而关闭回源证书检查。

启用顺序：配置 CDN 覆写回源头 → 配置应用 secret 与 `originAuthRequired` → 重启应用 → 检查 CDN 正常访问、直连缺 token 被拒。Compose 环境变化要 `docker compose up -d --force-recreate`。轮换目前是单一有效 token，应安排短维护窗口同步更新 CDN 与应用，不能假设两个值会同时有效。

关闭 CDN 时先保存配置，在仍受控的维护窗口内切回直连 Caddy、关闭 `originAuthRequired` 并移除 token，再改 DNS；否则直接访问会一直 403。不要把暂时关闭回源认证当作 CDN 故障的自动回退。

## Cloudflare 配置要点

- DNS 使用代理模式；CDN 到源站选择校验证书的 HTTPS 配置，回源 SNI / Host 与 Caddy 站点域名匹配。
- `/api` 和 `/api/*` 设置独立的 Bypass cache 规则；其他非哈希资产同样绕过。只有 `/assets/` 的成功资源允许遵守源站头缓存；检查更后面的规则没有覆盖这些决定。
- 不使用“忽略源站 Cache-Control”的 Edge TTL，不为 HTML / API 开启离线副本。Cloudflare [缓存规则](https://developers.cloudflare.com/cache/concepts/cache-control/)可覆写源站指令，因此不能只检查响应里是否存在 `no-store`。
- 维护官方 [IP ranges](https://www.cloudflare.com/ips/)；不启用将真实 IPv6 覆写成伪 IPv4 的设置。按官方 [请求头说明](https://developers.cloudflare.com/fundamentals/reference/http-headers/)处理 Worker 子请求及访客 IP 语义，不盲信任何单头。
- 使用所购产品支持的回源请求头覆写或站点专用 mTLS。若账户不支持秘密头覆写，可采用官方 [Authenticated Origin Pulls](https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/) 的站点级 / 主机级自有证书，或受控私有隧道；共享证书本身不能证明是你的站点。切换到纯 mTLS 方案时，只有部署完成且实测边界后才能不启用应用 token。本文不依赖 Workers 实现头注入。

## CloudFront 及其他 CDN

CloudFront 的 `/api`、`/api/*` 和默认行为使用 [CachingDisabled](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html#managed-cache-policy-caching-disabled)，只为 `/assets/*` 建立遵守源站头、Minimum TTL 为 0 的缓存行为。API 行为允许应用需要的 GET / HEAD / POST / DELETE 等方法，并通过 origin request policy 转发 Cookie、Origin、Content-Type 及所需请求头；禁缓存策略本身不代表这些头已经被转发。

CloudFront [Minimum TTL 大于 0 时可能缓存 no-store 响应](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/DownloadDistValuesCacheBehavior.html#DownloadDistValuesMinTTL)。用 [Origin custom headers](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html) 设置回源 token，它会覆盖同名访客头。不要将官方禁止的自定义头名强行用于 token；本项目使用独立的 `X-Airisu-Origin-Token`。

其他 CDN 按相同语义配置：API 强制绕缓存、静态仅遵守源站头、可信链正确、回源秘密头覆写、完整 HTTPS 校验。某厂商的“动态加速”“忽略参数”“智能缓存”名称不能直接等同于安全设置，部署后必须用下面的检查验证。

## 上线验证与升级

所有检查针对自己的域名和源站。先设置非敏感变量，再发请求：

```sh
airisu_url='https://observatory.xuetao.host'
curl --fail-with-body -i "$airisu_url/api/config"
curl --fail-with-body -i "$airisu_url/"
curl -i "$airisu_url/assets/does-not-exist-12345678.js"
```

预期 API / HTML 为 `no-store`，不存在的资源为不可缓存的 404。接着从 `dist/index.html` 选择**本次真实存在**的 JS / CSS 路径重复请求，检查缓存头以及供应商的 cache-status / Age；首次 MISS 正常，后续是否 HIT 取决于 CDN。不能用 `/assets/随便写一个名字.js` 返回 200 就判定配置成功。

```sh
curl --fail-with-body "$airisu_url/api/observe/network" \
  -H "Origin: $airisu_url" \
  -H 'Content-Type: application/json' \
  -H 'X-Forwarded-For: 192.0.2.123' \
  -H 'CF-Connecting-IP: 192.0.2.124' \
  --data '{"consent":true}'
```

返回 IP 应是测试设备的实际出口，不应变为这两个文档保留地址。换一个独立网络或客户端再测，不能共享上一个访客的结果。重复 `/api/config` 与会话请求不得出现缓存 HIT / 增长的 Age；多标签及 AI Cookie/配额流程按 [ACCEPTANCE.md](ACCEPTANCE.md) 复核。没有模型凭据时不要将真实 AI 作为通过项。

从 CDN 之外使用正确 Host/SNI 直连你的源站，确认被网络/Caddy拒绝，或在 token 认证层得到 403；只证明“不知道域名时访问 IP 失败”不充分。本机 `/api/health` 的例外不代表可以放行其他路径。检查应用端口没有公网暴露，供应商的错误页和健康探测也没有缓存敏感响应。

发布新版本时先上传新 hash 资源，再切换 HTML / 应用，保留上一版本 hash 资源至少覆盖最长会话期（默认 24 小时）及部署缓冲，让已打开页面还能加载延迟 chunk。新 HTML 不缓存；若发现此前误缓存，清除 CDN 的旧 HTML / API / 错误对象。不要覆盖同一个 hash 文件的内容；回滚恢复对应的源码、配置和构建资产。

## 隐私与验证边界

CDN 是 TLS 终止和请求处理方，会接触连接 IP、请求头、Cookie，以及经过它的 API 请求与响应。即使应用不记录访问日志，CDN 自身可能仍有日志和留存。部署者应公开实际 CDN 处理方与政策，关闭请求体日志、敏感头采集、额外统计脚本和不必要的错误上报，并审查供应商日志、备份和缓存配置。本页结束清理不能删除 CDN 自身的记录。

本次从 Caddy 官方下载接口取得 **Caddy 2.11.8**，直连和 CDN 两份模板均通过 `caddy adapt --validate`。还实际启动了隔离的 loopback Caddy：可信来源正确转发，伪造的 XFF 最左项没有成为访客 IP，冗余 IP 头被删除，回源 token 仅透传且缺失时不会自动补上，非白名单来源返回 403 并携带三项 `no-store`。该测试替换了监听端口、上游地址和测试 CIDR，不涉及公网域名或真实 CDN。

Docker 交付将源码和依赖归 root 所有，服务仍以 node 用户运行；Compose 根文件系统只读，只有会话目录与容量为 64 MiB 的 `/tmp` 使用可写 tmpfs。本机另以只读源码树、可写 runtime / 临时目录实际启动 Node 24，健康检查、静态首页和 SIGTERM 正常退出通过，写入源码被拒。当前执行环境不支持切换文件所有权到 UID 1000，且没有 Docker 程序，因此这不等于完成非 root 容器运行或镜像构建验证。

真实缓存 HIT、公开回源防护、生产证书、供应商 CIDR 更新及目标 VPS 仍需部署验收。官方资料核对日期：2026-11-05。
