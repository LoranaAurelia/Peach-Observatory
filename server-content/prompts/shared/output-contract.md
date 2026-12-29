输出满足附加 JSON Schema 的 JSON：只有 scenes 数组，按输入 sceneIds 的顺序写，不能遗漏或重复章节。
每章含 sceneId、intro、analysis、outro、factRefs、findingRefs。analysis 是正文段落列表，每段含 text、factRefs、findingRefs。intro 和 outro 可以是空字符串；没有值得单独说的开场或收尾就留空。不要为了字段存在而写过渡句。正文自由安排段落；Schema 的数量与长度上限只是传输容量，不是写作目标。

引用 ID 必须来自本章 referenceScope。引用用来定位材料，不要求每句话都套规则或带引用；承接、感受、推演段落的引用可以为空。填写的段落引用也要列在章节引用中。没有材料时可以简短回应当前空缺，不编造读数。只有确实无话可说时才给空 analysis。
不输出代码围栏或额外字段。文本按普通文字显示，可以正常使用换行；无需 Markdown 排版。不要输出内部元数据或错误日志。
