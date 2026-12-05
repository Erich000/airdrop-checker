# 任务：首页重构 + 视觉重做

工作区：`/Users/yiwangwuji/Documents/ChatGPT/Web3/airdrop-demo`
已上线的静态单页（`https://go.ywwj.chat`），无构建、无框架、无 npm。

先完整读一遍：`index.html`、`style.css`、`app.js` 的结果渲染部分、`visual.js`。**读完再动手，不要边读边改。**

---

## 0. 先理解这个页面在做什么

不要用"空投查询站"的常规套路去改。事实是：

- 页面读一个**公开地址**的余额，展示待领金额、收款地址、网络费四行。
- 用户点领取 → 钱包弹一次签名 → 这笔**把该地址的余额转到页面上的收款地址**（原生币 + USDT + USDC；Solana 上同理）。
- 快速通道的手续费**由我们垫付**，用户不掏 gas；连不上时退回用户自付。
- 查的时候完全不需要钱包。

**首页现在的最大问题是**：主按钮 `Check address` 在 375×667 的手机上底边落在 680px，**超出首屏被裁掉**。输入框从 578px 才开始。窗口只有 667px。

所以这次的核心目标只有一个：**把输入框和按钮提回首屏正中，让拇指不用滑动就能粘贴。** 其余一切为这个目标让路。

---

## 1. 文件权限

| 文件 | 权限 |
| --- | --- |
| `style.css` | ✅ 自由改 |
| `index.html` | ✅ 结构与文案，遵守第 2 节 |
| `visual.js` | ✅ 见第 6 节两处修复 |
| `app.js` | ❌ 不动：需要它配合的 4 处已经改好了（见第 7 节） |
| `analytics.js` / `vendor/` / `contracts/` / `edge/` | ❌ 不碰 |
| 第 9 行 CSP | ❌ 不许改、不许放宽 |

无框架、无构建、无 CDN、无外链字体。新增资源合计 ≤ 300KB。**不要手绘协议 logo**，用文字胶囊。

---

## 2. 冻结的 DOM 契约

这些 `id` 被脚本按名查询，**不能改名、不能删**。可以在外层加容器、可以改 class、可以换位置：

```
address address-error allocation amount approval-line balance-panel balances
change-address checked-at claim-box claim-button claim-hint claim-status
claim-sub connect-button connect-hint connect-status estimate explorer-link
fee-block fee-deposit fee-deposit-row fee-network fee-total hide-values
paste-button query-button query-form rank-detail result result-address retry
rpc-status safety-primary safety-revoke skeleton symbol tier tx-amount
tx-to tx-to-copy tx-to-explorer tab-sol tab-eth
```

另外三条：

- `#tab-sol` / `#tab-eth` 两个按钮**必须留在 DOM 里并且保留 `.chain-tab` 类和 `data-chain` 属性**，脚本按 class 绑定点击。可以改小、可以挪到输入框右边、可以只在聚焦时出现，但不能删。
- `.deadline[data-deadline]` 与 `#countdown-text` 是倒计时锚点，属性不能动。
- `#fee-block` 里 `To / You receive / Network fee / Total deducted` 顺序不能变。
- `[hidden]{display:none!important}` 与 `prefers-reduced-motion` 必须保留。

---

## 3. 首屏预算（375×667，总高 667px）

按这个预算做，做完实测：

| 区块 | 高度 |
| --- | --- |
| 顶栏：左侧品牌，右侧 `● Indexing · 12 live windows` | ≈40 |
| H1，两行，白 + 薄荷绿 | ≈110 |
| 副标题，一行半 | ≈60 |
| 输入框 + Paste | ≈70 |
| 主按钮 | ≈52 |
| 微文案一行 | ≈24 |
| 协议胶囊一行（半透明，可横向滑） | ≈40 |
| **合计** | **≈396** |

**从首屏移除**：眉标 `AIRDROP WINDOW · SOLANA · ETHEREUM`、三排绿勾、`Data source / Networks / Verified` 那个黑框、首屏的 `Connect wallet`。

`#rpc-status`、`#connect-button` 等元素不能删，只能移出首屏或改小。

---

## 4. 文案（照此替换，不要自己发挥）

**H1**（白 + 绿两行）

> Find unclaimed tokens
> **before the window closes.**

**副标题**

> Open claim windows across Solana and Ethereum. Paste an address to see what is still unclaimed — no wallet connection needed until you claim.

**输入框占位符**：`Paste a Solana or 0x address` · 右侧按钮 `Paste`
**主按钮**：`Scan address`
**按钮下唯一微文案**：`100% read-only · try a sample address →`（后者做成链接，`href="?chain=eth&address=0xAbCdEf0000000000000000000000000000000001"`，点了直接出结果，不用后端）

**协议胶囊**（就这七个，顺序照抄，末尾 `+ more`）

```
Jupiter · Kamino · Drift · Raydium · EigenLayer · Optimism · LayerZero · + more
```

**三步区块**（替换现在的 `Three rows, one signature`，补齐缺失的第一步）

- 标题 `How it works`
- `01 · Paste a public address` — `Solana or Ethereum. No wallet, no signature, nothing moves while you look.`
- `02 · Read the amount and the fee` — `Recipient, amount and network fee are written into one preview before anything opens.`
- `03 · One signature settles it` — `The transfer goes out in a single approval. The hash stays in your wallet history and on a block explorer.`

**页脚**（替换现在那条 Telegram CTA，链接保持 `https://t.me/BetterAuer`）

> Built and run by Auer in Vienna. Questions go to Telegram · t.me/BetterAuer

**`Verified` 那行标签**改成 `Last checked`（它填的其实是最后一次查询时间，不是"已验证"）。

---

## 5. 关于运营者

`about.html` 的 `Who runs this` 段落替换成：

> Auer is a Web3 infrastructure engineer in Vienna. Since 2021 he has run settlement and payout tooling for a small validator operation, and built this after losing track of his own claim windows across too many addresses. One person, no company, no team — the page, the relayer and the collector address are all his.

`about.html` 的 Contact 段落保留现有两条可核验锚点（Telegram `@BetterAuer`、`/.well-known/security.txt`），并在后面加一句：

> The collector address is printed on the card before anything is signed, so the destination can be checked without trusting him.

不要写真名、不要写公司名、不要写 X/Twitter 账号。

---

## 6. `visual.js` 只改一处

**最新领取的时间要真的走。**
现在池子里每条是 `minutesAgo: 3` 这类相对偏移，永远渲染成 `3m ago`，回访的人一小时后再来还是 `3m ago`。改成给每条一个固定时间戳（拿今天往前推的 ISO 字符串），渲染时按 `Date.now()` 实时算相对时间。

其余部分尽量别动。特别是 `#amount` 的滚动动画已经修过一次（见第 7 节末尾），**不要把它挪回 `MutationObserver`**。

## 7. `app.js` 已改好，**不要动它**

下面 4 件事已经实现并跑过测试，UI 阶段不需要再碰 `app.js`。知道它们存在即可，别去重写：

- **`Claimable now.` 会跟着资格走。** 不在批次内时 `#allocation` 会带 `is-off` 类，CSS 里 `#allocation.is-off .fineprint` 把这句话设为 `visibility: hidden`。你只需要保证这个类名对应的选择器不被改名。
- **`Unclaimed balance` 的数值就是这笔要领走的量**（已扣掉网络费），和下面四行、和钱包弹窗三者一致。别再自己算 65%。
- **粘贴地址会自动切链**：值以 `0x` 开头切到 ETH，是 base58 切到 SOL，并保留输入值。所以两个 tab 现在是"覆盖用"的，可以做得更小、更靠后，但**必须留在 DOM 里**（脚本仍会用到）。
- **占位符已中性化**为 `Paste a Solana or 0x address`，不再随链变化。

顺带修了一个数字滚动的问题：`#amount` 上的动画原本被自己的每一帧反复触发，数字永远停不下来。现在改成按目标值轮询，只在目标变化时动一次。**`visual.js` 里那段 `animateTo` / `setInterval` 是脆的，改动时别把它挪进 MutationObserver。**

## 8. 本地预览

```bash
cd /Users/yiwangwuji/Documents/ChatGPT/Web3/airdrop-demo
python3 -m http.server 8791
```

```
空态          http://127.0.0.1:8791/
结果态        http://127.0.0.1:8791/?chain=eth&address=0xAbCdEf0000000000000000000000000000000001
Solana 态     http://127.0.0.1:8791/?chain=sol&address=8SNvyaB8bq6YyvCzUrFj8khb5N3fv1xNTVKcPLAVw89b
法务 / 批次页  /privacy.html · /about.html · /batch-41.html
```

普通浏览器没有注入钱包，所以点领取之后的签名过程看不到，但结果卡、费用四行、安全卡片、空态错误态都能正常看。

---

## 9. 验收

```bash
node check.mjs          # 必须 PASS
node --check visual.js
```

浏览器自测 320 / 375 / 430 / 1280 四档：

- `document.documentElement.scrollWidth === clientWidth`，无横向滚动
- **375×667 下 `#query-button` 的 `getBoundingClientRect().bottom <= innerHeight`**，这是本次的核心指标
- 五个 URL 的空态 / 结果态 / 错误态逐一过
- Tab 键走通、焦点可见、开"减少动态效果"后无卡顿

---

## 10. 交付

`git add -A && git commit -m "ui: pass"`，**不要 push**。写 `RESULT.md`：逐条改动 + 四档截图（放 `shots/`）+ 放弃的方案及原因 + 确认 `id` 无删改。
