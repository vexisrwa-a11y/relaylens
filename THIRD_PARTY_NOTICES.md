# 第三方声明 / Third-Party Notices

本项目自身的代码以 MIT 许可证发布（见 `LICENSE`）。下面列出的是移植或转换自其他项目的部分；
它们仍然受各自上游许可证约束，`LICENSE` 不会改变这些内容的授权条件。

## 1. 数字指纹算法（`server/lib/fingerprint.mjs`）

Ordered-block + nuisance-Hellinger 归因算法，是下列项目的 JavaScript 移植：

| 上游 | 许可证 | 版权声明 |
|---|---|---|
| [kiss-kedaya/chanshui](https://github.com/kiss-kedaya/chanshui)（`internal/fingerprint`，Go 实现） | MIT | Copyright (c) 2026 Chanshui contributors |
| [xqy2006/ModelTrace](https://github.com/xqy2006/ModelTrace)（原始方法） | MIT | Copyright (c) 2026 xqy2006 |

移植结果用上游的参考答案逐位校验（`test/fixtures/fingerprint-oracle.json`，由 chanshui 的
`testdata/reference-oracle.json` 转换而来，见 `test/unit.test.mjs`）。

## 2. 数字指纹基线库（`server/data/fingerprint-bank.json`）

83 个模型的数字分布基线，由 `scripts/build-fingerprint-bank.mjs` 从 chanshui 的
`internal/fingerprint/bank.generated.json` 裁剪而来；上游为
[Ikaleio/dubias](https://github.com/Ikaleio/dubias)（原 `Ikaleio/lm-detector`，MIT，Copyright (c) 2026 xqy2006）
commit `720dadf3589b2db2ca4f3646f688915349631bfb` 的 `data/unified_bank.json`（经 chanshui 2026-12-15 同步），
数据源出 ModelTrace 的采集。文件内的 `provenance` 字段记录了来源提交与校验和。
`test/fixtures/fingerprint-oracle.json` 同步更新为该版本 `reference-oracle.json` 的 83 维参考结果。

chanshui 在自己的声明里提醒：其中 DeepSeek 的两份基线是它经官方接口自行采集的；Grok 4.6 / 4.7 的基线
是经第三方网关采集的，只能当作"该网关返回的这个型号名"的参考样本，不能独立证明模型身份。
再分发或商用这些数据之前，请自行核对上游仓库的许可证与条款。

## 3. 检测思路

连通、计费、缓存、流式、反作弊等检测项的设计参考了 chanshui（掺水）公开的文档与实现思路，
代码为本项目重新编写。GPT 官方 Responses 协议核验（`channel.gpt`）、Kimi KVV 参数/工具合约校验
（`channel.kimi`）与 DeepSeek 原厂判定（`channel.deepseek`）参考了 chanshui 的 `internal/gptcheck`、
`internal/kimicheck`、`internal/deepseekcheck`，并按本项目检测框架重写。
知识截止时间题库（`server/data/knowledge-anchors.mjs`）参考了 chanshui 的
`internal/knowledge/ladder.go` 中的公开事件锚点，改写为本项目的问答与判定格式。
图片 / 动图编码器（PNG、APNG、JPEG、GIF、WebP、PDF）、模拟中转站、网站前后端均为本项目原创，不含第三方代码。

## 4. MIT 许可证文本（适用于上面三个上游项目）

```
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 5. 商标

Claude、Anthropic、GPT、OpenAI、Gemini、DeepSeek、Grok、xAI、GLM 等名称是各自所有者的商标。
本项目与这些公司没有关联，也未获其背书。

## 6. 免责

指纹、计费测量、图片与动图识别、评分给出的是**证据**，不是对某个服务商身份、质量或合法性的担保。
