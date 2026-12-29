# 桃枝观测室 0.17.1

这次更新集中在中文对白和 AI 解读的语气。仍用 Node.js 24，依赖、数据库、权限流程、服务商、配额和采集范围不变。无需更改 Cloudflare 或 AI 配置。

## 从 0.17.0 升级

把增量包放到项目目录的上一级。在项目根目录执行以下命令。先备份现有程序和静态资源，尤其是自行改过的中文文案和提示词。增量包会替换同名文件，里面没有 `.env`、`config/`、`runtime/` 或 `dist/`。第二条命令只更新公开配置里的版本号，保留其他设置。

```bash
unzip -o ../Peach-Observatory-v0.17.1-update.zip
node -e 'const fs=require("node:fs"),f="config/public.json",c=JSON.parse(fs.readFileSync(f,"utf8")); c.version=require("./package.json").version; fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
npm run build
```

按原方式重启 Node 服务。若使用命名为 `peach-observatory` 的 PM2 进程，执行 `pm2 restart peach-observatory`。容器部署需要重建镜像并替换容器。若只提供静态页面，发布新 `dist` 后即可使用新版本的普通解读。更早版本请先升级到 0.17.0，或按完整包的 README 迁入原有配置。

打开首页，确认版本为 v0.17.1。Node 后端的 `/api/health` 也应显示 0.17.1。用新会话检查对白，已有的 AI 结果不会因为更换提示词而自动重新生成。若要回退，还原备份的程序、公开版本号和静态资源，再按原方式启动。

## 对白变化

- 语言章会跳过同一种语言的地区和书写变体，在已有列表中找另一个可用的语言示例。原始顺序仍在详情里。
- 报告用邀请函串起语言、时区和显示偏好。读数缺失、采样不一致，或访客撤回相应判断时，省略用不到的细节。
- 网络段落分开交代时区、实际请求和 WebRTC 候选。观测点全部、部分或没有回信时各有对应说法。
- 麦克风的声道、采样率和处理开关在同一段里说明。只有一项开关可读时，不提另一个开关的状态。
- 重新写了开机、继续阅读、纠错、权限实验、恢复和结束台词。中文内容在 `content/locales/zh-CN/`，AI 风格和例句在 `server-content/prompts/locales/zh-CN/`，分阶段指引在 `server-content/prompts/tasks/`。

## 验证范围

`npm run verify` 包含前后端边界、Svelte 和 TypeScript 检查、自动化测试和生产构建。可用 `npm run audit:copy -- --out ./outputs/copy-check` 在本机重新生成虚构样例，汇总见 [COPY-MATRIX-v0.17.1.json](COPY-MATRIX-v0.17.1.json)。

本版 889 项测试全部通过，Svelte 检查没有错误或警告。Vite 提示主脚本超过 500 kB，压缩前约 567 kB，gzip 后约 192 kB。7 个 AI 阶段的提示词均已完成离线组装检查。

另以 9 组样例将 11 个章节的结果组件分别按宽、窄两种模式渲染，逐段核对文字。这里检查的是生成的 HTML。没有在浏览器里复测排版、触摸或滚动，也没有调用真实模型、设备或外部观测点。
