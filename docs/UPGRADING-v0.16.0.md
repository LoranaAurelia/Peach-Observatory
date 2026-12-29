# 升级到 0.16.0

本版更新普通对白、系统与网络组合分析，并加入仅供管理员排障的 AI 日志和出站代理。没有数据库迁移。规则版本升为 9，内容版本升为 0.16.0；旧检查点恢复时会按现有规则在本机重算对白，保留原有观测、章节顺序和阅读锚点，不重新探测或发起付费生成。已省略的敏感值不会凭空补回；审阅全部新版分支可开始新调查。

## 部署

保留自己的 `.env`、`config/server.json`、`config/security.json`、品牌配置、MMDB 路径和持久数据。合并代码后执行 `npm ci && npm run build` 并重启进程；Docker 使用 `docker compose up --build -d`。仅替换前端 dist 不会更新 AI 后端。

新增 `https-proxy-agent`、`socks-proxy-agent`，锁文件已更新。Node.js 仍要求 24。旧 server.json 自动采用 `aiStartupCheck=true`、`aiStartupTimeoutMs=10000`，无需重建配置文件。

## AI 启用与诊断

`OPENAI_API_KEY`、`AIRISU_MODEL` 继续使用已有值。新增 `AIRISU_AI_ENABLED=true/false`，覆盖 `config/server.json` 的 `aiEnabled`；不设置则沿用配置。仅放入 Key 不会自动启用 AI。

启用 AI 还需至少 32 字符的 `AIRISU_HMAC_SECRET`，以及 server.json 中的 `inputPricePerMillion`、`outputPricePerMillion`、`dailyBudgetUsd`。三者必须大于零并满足原来的预算约束。请按实际模型价格配置，不用示例猜价格。缺项会在服务端启动错误里逐项列出配置名，不打印值。

启动后的检查使用配置中的模型，向 `/v1/models/{model}` 发一次 GET；默认上限 10 秒，不发送访客报告、提示词或生成请求，不自动重试。结果只写服务端控制台，不阻塞普通模式启动，也不因检查失败永久关闭 AI。

模型查询成功只证明这一请求的连接、认证和访问正常，**不能证明余额充足、Responses 请求参数兼容或生成输出有效**。仅有生成权限、无模型读取权限的 Key 可能在这一步返回 403，需结合权限设置判断。真实生成失败仍会单独记日志。

```sh
# 手动重复同一项只读检查，失败时退出码为 1
npm run ai:check

# Docker 查看最近的后端控制台输出
docker compose logs --tail=100 peach-observatory
```

日志包含事件、耗时、阶段、HTTP 状态、允许公开给管理员的固定错误分类、可用的 `req_...` 请求编号和 DNS/TLS/连接错误码。不会输出 Key、代理账号密码、访客报告、提示词、上游响应正文或原始异常对象。401、403、404、429、5xx、代理 407、连接和输出校验失败分别提示检查方向。429 的固定提示同时包含速率限制与额度不足，不能单凭 HTTP 状态分辨两者。

访客页面只显示简短回退提示；公开任务接口也只返回通用失败／结果未确认代码，具体原因保留在后端。失败、超时后沿用原来的任务去重与只读恢复，不自动重发付费生成。

## 仅用于 AI 的代理

在 `.env` 中设置一组：

```dotenv
AIRISU_AI_PROXY_URL=socks5://proxy.example:1080
AIRISU_AI_PROXY_USERNAME=your-user
AIRISU_AI_PROXY_PASSWORD='your-password'
```

也可以使用 `http://proxy.example:3128` 或 `https://proxy.example:443`。HTTP(S) 使用 CONNECT 隧道；SOCKS5 和 SOCKS5H 均由代理解析目标域名。可不加认证，也可写 `scheme://user:password@host:port`；URL 内的保留字符需要百分号编码。分开的非空账号／密码变量覆盖 URL 对应凭据，Compose 默认的空变量不会清除 URL 内的账号密码。

启动检查和正式生成共用同一实现。证书校验保持开启，禁止上游重定向；代理认证只发给代理，API Bearer Key 在到目标的 TLS 隧道内传输。超时和取消覆盖代理握手。容器里的 `127.0.0.1` 指容器本身，代理地址必须是容器实际可达的地址。

这些变量不改变浏览器自己的网络探测、IPQuery 查询或其他外部请求。清空 `AIRISU_AI_PROXY_URL` 并重启即可恢复 AI 直连。程序不安装或运行代理服务。

## 分析与文案

- 连接估计不在对白里复读 3g/4g、RTT 和带宽，原始值仍可在详情核对。
- 普通正文清理无关的“不是雇主／不是手机卡／不是住址”等尾句；来源和对象直接写进发现，实际冲突仍展示。AI 语气提示重新整理。
- 系统分开处理 UA、兼容平台、Client Hints、窗口／屏幕、触控／鼠标及图形。包含 Linux 桌面声明下的 Android 候选、Android 平板、iPad 桌面 Safari、ChromeOS、Windows 二合一，以及有对应补充字段时的 Windows 10／11 和 ARM64。没有足够线索时保留候选，不声称已识别具体硬件。
- 网络联合首选语言、具名时区和实际回显的出口归属。覆盖中文＋澳大利亚时区＋中国出口、反向海外出口、混合国家、重复同一 IP、缺失与数据库冲突；Perth 与上海虽然同为 UTC+8，仍是不同地区设置。
- 归属统计按已查到资料的请求数说明，未知请求不计入国家；同一 IP 的重复请求不会被说成多个独立出口，同一地址的矛盾归属不参与多数判断。观测服务器所在国家不作为出口国家。
- 新组合分析在本机生成，并补入 AI 展示，不新增上传原始 IP、区域回显登记、设备型号、坐标等数据。旧有 AI 安全摘要只新增 ChromeOS 系统族枚举。

这仍是对浏览器自报信息和数据库记录的推测。桌面模式、模拟器、远程环境和修改声明可造成歧义；本版没有把这些可能性写成已确认的访客身份或住址。

回滚时停止进程、换回旧代码和锁文件并重新安装／构建，保留自己的配置与密钥；旧版不认识的两个启动检查配置项须从 server.json 删除。旧规则读取过的新检查点按原有版本校验处理，不承诺跨版本逐段恢复。

实现参考：[Chrome Android 平板桌面模式](https://developer.chrome.com/blog/desktop-mode)、[Microsoft Client Hints 与 Windows 版本](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/how-to-detect-win11)、[Network Information 规范](https://wicg.github.io/netinfo/)、[Node 代理 Agents](https://github.com/TooTallNate/proxy-agents)。
