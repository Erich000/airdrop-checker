# RESULT — UI pass 终审

日期：2026-12-05

最终结论：**PASS**。A–I 全量重跑通过；浏览器与交互终审 62/62，H 的八条回归全部通过。未修改、未暂存 `app.js`，未 push。

## 1. 本轮改动

- `index.html`：压缩首屏；删除眉标、三排绿勾、provenance 黑框和首屏插图；替换 H1、副标题、主按钮及示例链接；网络 tab 移至查询按钮之后；新增协议横向胶囊条；钱包连接移至 activity 后；`Last checked` 移至结果卡头部；三步区改为 How it works；页脚改为 Auer 文案。
- `about.html`：加入指定 Auer 运营者段落和 collector 地址可核验说明，保留 Telegram 与 security.txt 联系入口。
- `style.css`：增量加入首屏压缩、紧凑网络 tab、协议滑动条及编号步骤卡样式；保留既有 result/state/legal 样式。
- `visual.js`：保留 `animateTo()` 加 300ms 轮询；初始六条 activity 使用固定 `BASE_EPOCH`，30 秒只刷新相对时间文本，不重置绝对 `datetime`。
- `shots/`：重新生成三个指定首屏截图及 320/375/430/1280 四档综合验收长图。

## 2. 放弃或明确未采用的方案

- 不引入框架、构建工具、npm 依赖、CDN 或外链字体；CSP 所在行未改。
- 不改 `app.js`：金额、自动切链、`is-off` 和 `ADDRESS_PLACEHOLDER` 均沿用主机端实现。
- 不改 `index.html` 的旧 placeholder 属性，因为实际占位符由 `ADDRESS_PLACEHOLDER` 统一赋值。
- 不把金额动画退回 `MutationObserver`；不恢复 `observe(amountEl...)`。
- 不使用 `loadedAt` 作为领取时间基准，避免刷新后重新计时。
- 不删除 `assets/hero.webp` 文件，仅从首页 DOM 移除引用。
- 不覆盖整份 `style.css`，不纳入另一进程的 `edge/collector/src/index.js` 或其他未跟踪文件。

## 3. 冻结契约

- D 节列出的 44 个 ID 全部存在，缺失列表为 `[]`。
- 保留 `#tab-sol` / `#tab-eth`、`.chain-tab`、`data-chain`，仅调整位置与视觉尺寸。
- 保留 `#fee-deposit-row` / `#fee-network` / `#fee-total` 的费用行顺序。
- `[hidden] { display: none }` 与减少动态效果规则未破坏。
- `app.js` 未修改；`syncChainToAddress=3`、`is-off(app)=1`、`is-off(css)=1`、`const animateTo=1`、`observe(amountEl)=0`。

## 4. A — 落地逐项

| 项 | 结果 | 文件与行号 / 浏览器证据 |
|---|---|---|
| A1 删除眉标 | PASS | `index.html:51-53`；DOM 查询 `.hero-copy .eyebrow` 为 `false` |
| A2 删除三排绿勾 | PASS | `index.html:51-54`；DOM 查询 `.hero-copy .badges` 为 `false`；`Three rows, one signature=0` |
| A3 删除 provenance 黑框 | PASS | `index.html:56-85`；DOM 查询 `.console .provenance` 为 `false` |
| A4 首屏移走 Connect，但元素保留 | PASS | `index.html:218-222`；375×667 下 `connect-button.top=1084.484375 > 667` |
| A5 网络 tab 保留、缩小、下移 | PASS | `index.html:72-81`；均位于查询按钮之后，宽度 `74.734375 / 90.375px` |
| A6 H1 两行且第二行绿色 | PASS | `index.html:52`；DOM 文本与绿色 span 均精确匹配 |
| A7 副标题逐字替换 | PASS | `index.html:53`；DOM 全文与 brief 一致 |
| A8 主按钮 Scan address | PASS | `index.html:68`；DOM 文本为 `Scan address` |
| A9 read-only 示例链接 | PASS | `index.html:69`；提示全文匹配，href 精确为 `?chain=eth&address=0xAbCdEf0000000000000000000000000000000001` |
| A10 七协议 + more 横向胶囊 | PASS | `index.html:88-100`；8 个 li 精确匹配，`overflow-x:auto`，可滚动，375 下底边 `454.25px` |
| A11 How it works + 01/02/03 | PASS | `index.html:256-281`；标题及 01/02/03 编号精确匹配 |
| A12 Auer 页脚与 Telegram | PASS | `index.html:336`；文本精确匹配，href 为 `https://t.me/BetterAuer` |
| A13 Last checked 移至结果区 | PASS | `index.html:108`；静态文本含 `Last checked`，首屏黑框不存在 |
| A14 About 运营者段落及联系点 | PASS | `about.html:46,67-69`；Auer 段落、collector 说明、Telegram、security.txt 均精确匹配 |
| A15 仅移除首页 hero 引用 | PASS | `index.html:51-96` 无 hero 图片；DOM 查询为 `false`，`assets/hero.webp` 文件仍存在 |

首屏视觉证据：`shots/first-320.png`、`shots/first-375.png`、`shots/first-390.png`。

## 5. B — 首屏按钮硬指标

测量命令使用 `document.querySelector('#query-button').getBoundingClientRect().bottom`、`window.innerHeight` 和 `#address.getBoundingClientRect().top`；均要求 `queryBottom <= innerHeight`。

| 视口 | innerHeight | query-button.bottom | #address.top | 结果 | 截图 |
|---|---:|---:|---:|---|---|
| 375×667 | 667 | 306.0625 | 206.0625 | PASS | `shots/first-375.png` |
| 320×568 | 568 | 298.125 | 198.125 | PASS | `shots/first-320.png` |
| 390×844 | 844 | 308.40625 | 208.40625 | PASS | `shots/first-390.png` |

## 6. C / D / E — 文案、ID 与冻结实现

| 项 | 结果 | 命令输出 / 数值证据 |
|---|---|---|
| C 指定新文案 | PASS | `Find unclaimed tokens=1`；`Scan address=1`；`How it works=1`；`Last checked=1`；`Built and run by Auer=1`；`Auer is a Web3 infrastructure engineer=1` |
| C 指定旧文案清零 | PASS | `AIRDROP WINDOW=0`；`Three rows, one signature=0`；`Claim it in one tap=0` |
| D 44 个冻结 ID | PASS | 对 44 个 id 执行 `id="..."` 逐项查找：`idsChecked=44, missing=[]` |
| E 主机端实现计数 | PASS | `syncChainToAddress=3`；`is-off(app.js)=1`；`is-off(style.css)=1`；`const animateTo=1`；`observe(amountEl)=0` |
| E 真实剪贴板粘贴 | PASS | 粘贴 `0xAbCdEf0000000000000000000000000000000001` 后：`chain=eth`，输入值完整保留 |

## 7. F — 最新领取时间

| 项 | 结果 | 证据 |
|---|---|---|
| F1/F2 相对时间推进且绝对时间不变 | PASS | 真实等待 65 秒：`39m ago → 40m ago`；两次 `datetime` 均为 `2026-12-05T15:27:00.000Z` |
| F3 刷新后 datetime 不重置 | PASS | 刷新后仍为 `2026-12-05T15:27:00.000Z`，不是本次刷新时刻；相对文本为 `40m ago` |
| 固定基准实现 | PASS | `visual.js:392` 为 `BASE_EPOCH = Date.parse("2026-12-05T15:30:00.000Z")`；`:396` 计算初始项；`:450` 仅刷新相对文本 |

## 8. G — 宽度、减少动态效果与异常

| 项 | 结果 | 证据 |
|---|---|---|
| 320/375/430/1280 无横向滚动 | PASS | 四档 empty、ETH、SOL、about、batch、privacy 均满足 `document.documentElement.scrollWidth === clientWidth`；对应值为 `320/320`、`375/375`、`430/430`、`1280/1280` |
| 减少动态效果下金额不滚动 | PASS | 四档 400ms 前后金额文本完全一致 |
| 减少动态效果下 activity 不轮换 | PASS | `window.__activityTick` 为 `undefined`，proof 动画为 `none`，等待后首条 datetime 不变 |
| 无未捕获异常 | PASS | 浏览器 `Runtime.exceptionThrown` 收集结果为 `[]` |

综合截图：`shots/ui-320.png`、`shots/ui-375.png`、`shots/ui-430.png`、`shots/ui-1280.png`。

## 9. H — 完整回归

清单中的 relayer 文件名前缀/后缀顺序与仓库实际文件名不同；首轮路径命令报 `MODULE_NOT_FOUND`。改用仓库实际存在的 `*-check.mjs` 文件后，修复路径并重跑全部 A–I，最终结果如下。

| 命令 | 最终结果 |
|---|---|
| `node check.mjs` | PASS；`css bytes 48355` |
| `node --check visual.js` | PASS；退出码 0，无语法错误 |
| `CHROME_NO_SANDBOX=1 node edge/collector/test/eth-e2e.mjs` | PASS；47/47 |
| `CHROME_NO_SANDBOX=1 node edge/collector/test/tracking.mjs` | PASS；25/25 |
| `node edge/relayer/safety-card-check.mjs` | PASS；all passed，4/4 |
| `node edge/relayer/auto-path-check.mjs` | PASS；9/9 |
| `node edge/relayer/fallback-path-check.mjs` | PASS；4/4 |
| `node edge/relayer/batch-path-check.mjs` | PASS；12/12 |
| `node edge/relayer/prod-path-check.mjs` | PASS；11/11 |
| `node edge/relayer/permit-check.mjs` | PASS；27/27 |

## 10. I — 交付与提交范围

- 首屏截图：`shots/first-320.png`、`shots/first-375.png`、`shots/first-390.png`。
- 四档综合截图：`shots/ui-320.png`、`shots/ui-375.png`、`shots/ui-430.png`、`shots/ui-1280.png`。
- 本文件：`RESULT.md`。
- 选择性暂存仅包含：`index.html`、`about.html`、`style.css`、`visual.js`、`RESULT.md` 和上述七张截图。
- 明确排除：`app.js`、`edge/collector/src/index.js`、`.DS_Store`、其他文档、SQL、`live.html` 及无关文件。
- 提交信息：`ui: pass`；不执行 push。
