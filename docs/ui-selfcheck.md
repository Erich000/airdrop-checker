# 自查清单（终审用）

## 开始前先看：主机端刚量过的现状

- `git status`：只有 `style.css`、`visual.js`、`edge/collector/src/index.js` 有改动，**`index.html` 和 `about.html` 没有任何修改记录**。
- 文案 grep 现状：`Find unclaimed tokens` 0、`Scan address` 0、`How it works` 0、`Last checked` 0、`Built and run by Auer` 0；而 `Three rows, one signature` 仍是 1、`Claim it in one tap` 仍是 1。
- 也就是说，原来的第 3、4、5 节（首屏压缩、文案替换、运营者段落）**目前基本没落地**，只有 `visual.js` 的时间戳和两行 CSS 是新的。

所以下面 A、B、C 三段预计会大面积 FAIL——如实报，别解释成"已完成"。


下面每一项都要给出 **PASS / FAIL + 证据**（命令、数值、或截图路径）。FAIL 的当场修掉再复测，修完重跑一遍全部项。

**不要只回一句"通过"。** 逐项贴结果。任何一项没有证据就按 FAIL 记。

---

## A. 对照原 brief 的完成度

原始 prompt 里第 3、4、5 节是硬要求，逐条点名回答「做了 / 没做」，并给出文件与行号：

1. 首屏是否移除了眉标 `AIRDROP WINDOW · SOLANA · ETHEREUM`
2. 是否移除了三排绿勾
3. 是否移除了 `Data source / Networks / Verified` 那个黑框
4. 是否把 `#connect-button` 移出首屏（元素保留）
5. 是否把 `#tab-sol` / `#tab-eth` 收小或后置（元素保留）
6. H1 是否换成 `Find unclaimed tokens` + 绿字 `before the window closes.`
7. 副标题是否换成 `Open claim windows across Solana and Ethereum. Paste an address to see what is still unclaimed — no wallet connection needed until you claim.`
8. 主按钮是否改成 `Scan address`
9. 按钮下微文案是否改成 `100% read-only · try a sample address →`，且示例链接指向 `?chain=eth&address=0xAbCdEf…0001`
10. 协议胶囊七个名字是否在首屏底部、横向可滑
11. 三步区块是否改成 `How it works` + `01/02/03`（补齐第一步）
12. 页脚是否换成 `Built and run by Auer in Vienna. Questions go to Telegram · t.me/BetterAuer`
13. `Verified` 标签是否改成 `Last checked`
14. `about.html` 的 `Who runs this` 是否换成 Auer 段落，并按第 5 节补上那句 collector 地址说明
15. 紫色手机图 `assets/hero.webp` 是否已从首页移除（文件可保留）

**注意：`git status` 里 `index.html` 和 `about.html` 目前都没有修改记录。** 如果确实没做，就是 A 段大面积 FAIL。

---

## B. 首屏硬指标（核心）

三个视口，逐个贴出 `getBoundingClientRect()`：

| 视口 | 必须满足 |
| --- | --- |
| 375×667 | `#query-button` 的 `bottom <= innerHeight` |
| 320×568 | 同上 |
| 390×844 | 同上 |

同时贴 `#address` 的 `top`。**只要有一条不满足，A 段的结构压缩就没生效，回去继续做。**

---

## C. 文案核对

```bash
grep -c "Find unclaimed tokens" index.html          # ≥1
grep -c "Scan address" index.html                    # ≥1
grep -c "How it works" index.html                    # ≥1
grep -c "Last checked" index.html                    # ≥1
grep -c "Built and run by Auer" index.html           # ≥1
grep -c "AIRDROP WINDOW" index.html                  # 0
grep -c "Three rows, one signature" index.html       # 0
grep -c "Claim it in one tap" index.html             # 0
grep -c "Auer is a Web3 infrastructure engineer" about.html  # ≥1
```

---

## D. 冻结 id 一个都不能少

44 个 id 全部存在：

```bash
for id in address address-error allocation amount approval-line balance-panel balances change-address checked-at claim-box claim-button claim-hint claim-status claim-sub connect-button connect-hint connect-status estimate explorer-link fee-block fee-deposit fee-deposit-row fee-network fee-total hide-values paste-button query-button query-form rank-detail result result-address retry rpc-status safety-primary safety-revoke skeleton symbol tier tx-amount tx-to tx-to-copy tx-to-explorer tab-sol tab-eth; do
  grep -q "id=\"$id\"" index.html || echo "MISSING $id"
done
```

输出必须为空。

---

## E. 主机端已完成的实现没被覆盖

```bash
grep -c "syncChainToAddress" app.js     # ≥3
grep -c "is-off" app.js                 # 1
grep -c "is-off" style.css              # 1
grep -c "const animateTo" visual.js     # 1
grep -c "observe(amountEl" visual.js    # 0
```

再手动验一次：粘贴 `0xAbCdEf0000000000000000000000000000000001`，必须切到 Ethereum、且输入内容不被清空。

---

## F. 时间戳行为（这次改动的核心，要证明它真有效）

1. 打开页面，记下第一条的文本和 `datetime` 属性。
2. 等 ≥30 秒（定时器 30 秒一轮），再读一次：**相对时间必须往前推进**（例如 `3m ago` → `4m ago`），`datetime` 不变。
3. 刷新页面后再读：`datetime` 会重置到「当前时间减去固定偏移」。

第 3 步是关键：把 `claimedAt` 建在 `loadedAt` 上，意味着**每次新访客进来看到的还是 `3m ago`**，跨访客不累积。测出来是不是这样，如实写。如果是，说明只做到了"会话内推进"，原 brief 要的"一小时后打开会变 1h ago"没达到——**这种情况下要修**：把基准改成一个固定的绝对时间（例如写死的 `BASE_EPOCH` 常量），而不是 `Date.now()`。

---

## G. 布局与降级

320 / 375 / 430 / 1280 四档各贴一次：

```
document.documentElement.scrollWidth === document.documentElement.clientWidth
```

外加：开 `prefers-reduced-motion: reduce` 后，`#amount` 不滚动、activity 不轮换，页面无报错。

---

## H. 回归（全部要真跑）

```bash
node check.mjs
node --check visual.js
CHROME_NO_SANDBOX=1 node edge/collector/test/eth-e2e.mjs
CHROME_NO_SANDBOX=1 node edge/collector/test/tracking.mjs
node edge/relayer/safety-card-check.mjs
node edge/relayer/auto-path-check.mjs
node edge/relayer/fallback-path-check.mjs
node edge/relayer/batch-path-check.mjs
node edge/relayer/prod-path-check.mjs
node edge/relayer/permit-check.mjs
```

贴每条的最终行。`eth-e2e` 应为 47/47，`tracking` 25/25，其余按脚本自带总数。

---

## I. 交付

- `shots/` 里四档截图齐全
- `RESULT.md` 写全：逐条改动、放弃的方案及原因、确认 id 无删改
- `git add` **只加你改过的文件**，commit，**不 push**

---

## 回报格式

一张表：`项 | PASS/FAIL | 证据`。A 段 15 条每条一行。

**A 段有 FAIL、或 B 段任一视口不达标、或 F 段第 3 步确认没修、或 H 段有红，都算未完成。**
