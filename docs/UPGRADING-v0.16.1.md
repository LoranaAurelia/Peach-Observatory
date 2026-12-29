# 升级到 0.16.1

本版修复阅读分段与底部跟随，补充 AI 校验错误的服务端诊断。基于 0.16.0 / 0.16.0-repacked；无新增依赖，无数据库迁移。

## 更新

完整包请按原来的部署方式更新，并保留自己的 `.env`、config、持久数据和 MMDB。小更新包只包含变动源码、测试、说明及新 dist，不包含 `.env` 或 config，可在现有 0.16.0 项目根目录解压覆盖。

```sh
# 在项目根目录操作；先保留一份当前程序文件用于回滚
unzip -o /path/to/Peach-Observatory-v0.16.1-update.zip
npm run build
# 随后使用自己的 systemd / PM2 / Node 启动方式重启服务
```

Docker 部署需 `docker compose up --build -d`。仅更新 dist 无法应用服务端诊断。小更新包没有依赖变化，不必重设 Key、代理或价格配置；完整包依旧可以使用 `npm ci && npm run build`。

小更新包保留了部署者的 config/public.json，因此其中展示的配置版本可仍为 0.16.0；package 和内容版本已是 0.16.1。若希望所有版本标记一致，仅将自己 public.json 的 version 改为 0.16.1，保留其他选项。缓存旧 HTML 的代理需要按原部署政策刷新页面。

## 阅读行为

每个“接着说”分页都有独立的回复块，署名和消息边界重复显示；上一块的文字不变。分页逻辑由演出与显示共用，展开全部、查看历史或恢复也保留这些边界，不新增服务器阅读状态。

继续下一段或下一章会恢复底部跟随。输出增长时会滚到新内容；手动上翻会取消排队的自动滚动，直到用户重新滑到底部或选择阅读最新内容。手动查看旧记录、详情和一次展开全章仍可保持阅读锚点，自动调整不会重新抢焦点。

## AI_INVALID 现在怎样读

GPT-6 Luna 官方标明支持 Responses 与 Structured Outputs。之前的“检查模型对 Responses / JSON Schema 的支持”只是本程序的统一提示，不能用来判断模型能力。

新日志仍使用 event=request_failed、code=AI_INVALID，但会给出更细的 phase 和 validationReason。下面是**构造示例**，并非原始请求的诊断结果：

```json
{"event":"request_failed","stage":"local","phase":"narration_validation","httpStatus":200,"requestId":"req_example","code":"AI_INVALID","validationReason":"VOICE_SELF_REFERENCE","sceneId":"identity","sceneIndex":0,"field":"intro","validationHint":"角色自称未遵循约定，例如使用了“我／我们”。"}
```

| 字段／原因 | 含义 |
| --- | --- |
| phase=response_json / response_envelope | HTTP 正文的 JSON 或 Responses 外层对象检查 |
| phase=narration_json / narration_schema | output_text 的 JSON 与本项目字段约束 |
| phase=narration_validation | 引用、角色口吻与事实推断等业务校验 |
| NARRATION_SCHEMA | 查看 field 和 issueType，定位类型、长度、缺项或额外键 |
| SCENE_MISSING / SCENE_DUPLICATE | 章节不完整或重复 |
| SCENE_REFERENCE_INVALID / PARAGRAPH_REFERENCE_NOT_IN_SCENE | 引用不属于该章，或没有列入章级集合 |
| VOICE_SELF_REFERENCE / FRAMING_FACT | 自称不符；或 intro/outro 含应放到 analysis 的事实 |
| NUMBER_NOT_IN_EVIDENCE / SOURCE_CLAIM_MISMATCH | 数字无引用依据；或来源、单位、对象不符 |
| DEVICE_RULE_MISSING / DEVICE_CERTAINTY | 设备判断缺少对应规则或不确定措辞 |
| TERM_NOT_IN_EVIDENCE | 正文含证据和术语名单之外的英文词，需结合规则排查是否误拦截 |

sceneIndex、paragraphIndex 从 0 开始。只输出固定字段和已知规则名称，不打印生成原文、输入报告、任意 Schema 键名、Key、代理地址或账号密码。公开接口仍返回通用失败，不把这些诊断送给访客。没有增加自动重试或额外生成请求。

## 验证与限制

完整 `npm run verify`：821 项测试通过，Svelte 零错误／零警告，TypeScript、边界检查和生产构建通过。新增 14 项 AI 诊断回归、1 项自动跟随回归；既有渲染测试新增独立回复、旧回复不变及恢复分段断言，旧的“到底部也不恢复跟随”断言按新需求改正。

UI 验证使用实际 Svelte 服务端渲染和模拟原生滚动事件的控制器测试。当前环境没有可用的浏览器执行文件，下载浏览器的尝试未取得完整压缩包，因此未做真实浏览器视觉／触摸实测；自动检查不能替代部署后的实际阅读感受。没有运行真实模型请求，不能从旧版的一条 AI_INVALID 日志恢复当时究竟触发哪条规则。

回滚时恢复备份的程序文件并重新构建／重启；本版没有改变数据库或代理配置。

参考：[GPT-6 Luna 官方模型说明](https://developers.openai.com/api/docs/models/gpt-6-luna)、[Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)。
