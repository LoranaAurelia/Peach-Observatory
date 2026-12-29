# 桃枝观测室 0.18.0 · English

首页和恢复页右上角可选 English 或中文。开始后这一轮使用同一种语言。可以直接分享带 `?lang=en` 或 `?lang=zh-CN` 的地址。地址参数优先，其次是访客点按钮时存进本机的偏好，最后才是 `config/public.json` 中的 `locale`。默认值为 `zh-CN`。想让新访客默认看到英文，改成 `en` 再构建。禁用本地存储时仍可使用链接。

English is available on the welcome and recovery screens. Use `?lang=en` to open the English version directly. A standard save can be retold from the readings it still contains. For an AI report, switch to its original language to resume without requesting another generation. Changing the interface language leaves the browser’s reported language list untouched.

## 从 0.17.1 升级

继续用 Node.js 24。依赖、模型设置、费用与配额、数据库和反向代理配置不变。升级时前端和 Node 服务都要更新。增量包从项目根目录解压，不包含 `.env`、`config/`、`dist/`、`node_modules/` 或 `runtime/`。如有本地修改，先备份代码、文案、配置和静态资源。以下命令假设压缩包放在项目目录上一级。

```bash
unzip -o ../Peach-Observatory-v0.18.0-update.zip
node -e 'const fs=require("node:fs"),f="config/public.json",c=JSON.parse(fs.readFileSync(f,"utf8")); c.version=require("./package.json").version; fs.writeFileSync(f,JSON.stringify(c,null,2)+"\n")'
npm run build
```

第二条命令只更新公开配置的版本号。按原方式重启服务。使用 PM2 且进程名为 peach-observatory 时，执行 `pm2 restart peach-observatory`。容器部署请重建镜像并替换容器。静态部署只支持本地功能，重新发布构建后的 dist 即可。若使用 CDN 缓存入口 HTML，请同步刷新。更早版本建议使用完整包，并按 README 迁移已有配置。

检查首页和 `/api/health` 的版本号。打开 `/?lang=en`，确认顶部为 Peach Observatory，并看到 Start locally。再切回中文，确认出现“开始本地观察”。回退时恢复备份的程序、静态文件和公开版本号，再按原方式启动。

## 进度和数据

- 切换语言会重新加载入口页。按钮只在开始前和恢复前出现，运行中的检测、权限提示和 AI 任务不会被按钮打断。
- 普通模式允许跨语言恢复，用存档中仍可读的记录和当前规则重新生成本地对白。旧版未标明语言的存档按中文处理。敏感原值不会随语言切换恢复。
- AI 模式的报告保留原来的语言。选择其他语言后，恢复卡片会提供切回原语言的按钮。恢复可能查询已存在的任务状态，不会因为切换语言重新生成或重置配额。敏感章节仍按原规则脱敏，必要时以本地解读补足。
- 浏览器报告的语言列表、时区和原始字段保持原值。访客另行选择查地名时，英文版向地名服务请求英文，显示的地名仍以服务商实际返回为准。
- AI 模式的英文请求附带 `locale: "en"`。后端按每个请求独立选择提示词和证据解释，旧版省略该字段时使用中文。中英文沿用同一套证据引用和输出结构检查。英文提示词要求英文输出，模型偶尔偏离语言指令时不会自动重试。

## 文案和验证

两套文案在 `content/locales/zh-CN/` 和 `content/locales/en/`。AI 英文角色、例句与各阶段任务在 `server-content/prompts/locales/en/`。默认品牌文字的英文对应项在 `ui/language.json`。部署者自定义的品牌字段按原文保留。

```bash
npm run verify
npm run audit:copy -- --out ./outputs/copy-zh
npm run audit:copy:en -- --out ./outputs/copy-en
```

本次 898 项自动化测试通过。中英文分别用 13,457 组合成样例检查了 148,027 个章节，汇总见 [COPY-MATRIX-v0.18.0.json](COPY-MATRIX-v0.18.0.json)。另按两种宽度模式离线渲染了每种语言的 198 个结果组件和 99 个详情组件，并检查首页与恢复入口。验证覆盖场景文本、占位符、英文单复数、存档与导出脱敏、七阶段 AI 提示词和模拟返回。未实测设备排版、触摸手势或真实付费模型。Vite 提示主脚本超过 500 kB，当前两套文案一起打包，主脚本压缩后约 237 kB。
