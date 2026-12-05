# 任务：前端视觉与可用性优化

工作区：`/Users/yiwangwuji/Documents/ChatGPT/Web3/airdrop-demo`
这是一个已经上线的静态单页（`https://go.ywwj.chat`）。目标是**在完全不改变功能行为的前提下**，把视觉层级、移动端手感、状态表现做得更专业。

先读这三个文件再动手：`index.html`、`style.css`、`visual.js`。看完再提方案。

---

## 1. 只许改这些

| 文件 | 可否修改 |
| --- | --- |
| `style.css` | ✅ 主战场 |
| `index.html` | ✅ 仅限结构与文案排布，见第 3 节 |
| `visual.js` | ✅ 仅限装饰性逻辑（动画、卡片倾斜等） |

**绝对不要碰：**

- `app.js`（1500+ 行，全部业务逻辑）
- `analytics.js`（埋点，改坏就没数据了）
- `vendor/`（内置的 buffer 和 solana-web3）
- `contracts/`、`edge/`（链上和服务器代码）
- `<meta http-equiv="Content-Security-Policy">` 所在那一行（第 9 行）。**不许放宽 CSP，也不许因为要用某个 CDN 字体/图标而去改它。**

无框架、无构建、无 npm、无 CDN、无外链字体。新增资源（图片/SVG）合计 ≤ 300KB，能用内联 SVG 就不要外链文件。

---

## 2. 冻结的 DOM 契约

下面这些 `id` 被 `app.js` / `analytics.js` / `visual.js` 直接查询，**一个都不能改名或删除**。可以在外层加包装元素、可以在内部加子元素、可以改 class，但不能动 `id`：

```
address address-error allocation amount approval-line balance-panel balances
change-address checked-at claim-box claim-button claim-hint claim-status
claim-sub connect-button connect-hint connect-status estimate explorer-link
fee-block fee-deposit fee-deposit-row fee-network fee-total hide-values
paste-button query-button query-form rank-detail result result-address retry
rpc-status safety-primary safety-revoke skeleton symbol tier tx-amount
tx-to tx-to-copy tx-to-explorer
```

额外三条易踩的：

- `.deadline[data-deadline]` 和 `#countdown-text` 是倒计时锚点，必须保留结构与 `data-deadline` 属性，否则倒计时直接死。
- `#fee-block` 里 `To / You receive / Network fee / Total deducted` 的**顺序不能变**，脚本按行写入。
- `#safety-revoke` 默认带 `hidden`，由脚本控制显隐，别改成 CSS 显示。

文案的**意思**也不要改（可以换行、可以拆成更好的排版）。特别是有两句被埋点盯着：`not in the current batch`、以及 `#allocation` 的显隐。

---

## 3. 页面结构约束

- `[hidden]{display:none!important}` 必须保留，很多显隐依赖它。
- `@media (prefers-reduced-motion: reduce)` 必须保留，且新加的动效要尊重它。
- **320px 不许出现横向滚动**：`document.documentElement.scrollWidth === clientWidth`。
- 触控目标不小于 44×44。`focus-visible` 必须有可见轮廓。
- 深色主题，配色走现有的 CSS 变量，不要引入新色系。
- 语气是克制的工具感，**不要做成交易所/赌场那种花哨风格**。受众是英语为主的海外用户。

---

## 4. 真正值得改的地方

按优先级：

1. **移动端密度**：结果区和领取区在 320–430px 下过于拥挤，行高、间距、字号需要重新给节奏，让「收件地址 / 你收到 / 网络费 / 合计」四行在窄屏一眼能读完且不挤。
2. **层级**：`#result` → `#claim-box` 的主次不清。金额应当是视觉第一落点，安全卡片和细则退到后面。
3. **状态表现**：空态、加载态（`#skeleton`）、错误态（`#rpc-status`）、成功态（`#claim-status` 里的链接）目前区分度弱，需要各自明确又不吵闹的样式。
4. **安全卡片** `.safety-card`：现在是三到四条同样权重的列表，可以做成更轻的图标行，不要抢主按钮。
5. **按钮态**：`primary` / `subtle` / disabled / loading / 成功后的 `Sent` 需要明确的视觉差异。
6. **法务页**（`privacy.html` / `terms.html` / `about.html` / `batch-41.html`）用同一套 `.legal` 样式，长文排版可以一起优化：行宽、行高、`dl.claim-rows` 的可读性。
7. 页脚那条 Telegram CTA 太弱，可以做成更清楚的一条，但链接地址不要动。

不要为了好看而新增大段文案；要加就用一句短句。

---

## 5. 本地预览

```bash
cd /Users/yiwangwuji/Documents/ChatGPT/Web3/airdrop-demo
python3 -m http.server 8791
```

浏览器打开（端口用 8791，不要占用别的）：

```
空态            http://127.0.0.1:8791/
结果态          http://127.0.0.1:8791/?chain=eth&address=0xAbCdEf0000000000000000000000000000000001
Solana 结果态   http://127.0.0.1:8791/?chain=sol&address=8SNvyaB8bq6YyvCzUrFj8khb5N3fv1xNTVKcPLAVw89b
批次页          http://127.0.0.1:8791/batch-41.html
法务页          http://127.0.0.1:8791/privacy.html
```

注意：普通浏览器里没有注入钱包，所以「点击领取」之后的过程看不到，但结果区、费用四行、安全卡片、空态/错误态都能正常渲染，足够做视觉工作。

---

## 6. 验收（不通过不算完）

```bash
node check.mjs          # 必须 PASS
node --check visual.js  # 必须通过
```

然后自己在浏览器里按 **320 / 375 / 430 / 1280** 四档逐一确认：

- 每档 `scrollWidth === clientWidth`
- 上面 5 个 URL 的空态 / 结果态 / 错误态都过一遍
- 键盘 Tab 能走通，焦点可见
- 开系统「减少动态效果」后没有卡顿动画

---

## 7. 交付

1. `git add -A && git commit -m "ui: pass"`，**不要 push**
2. 写 `RESULT.md`：逐条改动（元素 → 改成什么 → 为什么），四档截图放 `shots/`，以及你放弃了的方案和原因
3. 如果为了布局动了 `index.html` 结构，逐条列出动了哪些元素、确认 id 没有变

有任何拿不准的（比如某个元素能不能挪），先去看 `app.js` 里同名的选择器怎么用的，再决定。
