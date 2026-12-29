# 站点字体

页面默认使用随站点部署的字体，没有模式开关，也不向第三方字体服务发请求。

- 正文：Noto Sans CJK SC 的 WOFF2 子集，独立命名为 Peach Observatory UI。
- 终端英文、数字和符号：DejaVu Sans Mono 的 WOFF2，独立命名为 Peach Observatory Mono；中文由站点中文字库补齐。
- CSS 与字体内部名称都已改为站点名称，`src` 仅使用随包资源，不使用 `local()` 匹配系统字体。
- `#app` 内统一使用重要字体声明。等宽区域通过独立变量保留等宽排版，按钮、输入框、对话框和正文均覆盖。
- 首页字体预加载；中文其余字符按 `unicode-range` 分包，有用到才加载。常用字符按频率分组，完整保留来源字库支持的 44,810 个码位。加载失败仍有系统回退，文字缩放、选择和复制不受限制。
- Logo 使用既有 SVG 路径，不依赖字符字体。字体测量与 Canvas 探针使用自己的显式字体配置，页面覆写不改变测量配置。

这能处理通常的系统字体回退和页面普通样式覆写。浏览器的用户重要规则、底层字体替换、禁止网页字体等行为仍可能优先，CSS 无法承诺绕过所有 ROM。没有国产 ROM 真机实测结果。

字体放在 `apps/web/src/assets/fonts/`；每个字体的大小与 SHA-256 在 `manifest.json` 中。字体版权与完整许可分别在 `LICENSE-Noto.txt`、`LICENSE-DejaVu.txt` 中，来源字体的版权信息也保留在字体文件内。

需要重新制作字库时，在有 Python 与 Debian 字体包的环境运行：

```sh
# 字体来源：fonts-noto-cjk、fonts-dejavu-core
python3 -m pip install 'fonttools[woff]'
python3 scripts/build-site-fonts.py
npm run verify
```

常规部署无需 Python，也无需重新生成字体；字体已经随更新包提供。构建后更新全部 dist 静态资源，勿只替换 HTML 或 JS。

参考：[CSS Fonts](https://www.w3.org/TR/css-fonts-4/)、[CSS 层叠优先级](https://www.w3.org/TR/css-cascade-5/#importance)。
