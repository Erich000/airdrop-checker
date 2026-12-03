# 交办：补齐领取链路的埋点与失败归因（可直接执行）

> 交给外部 AI 执行。执行完由 DSH 验收。

## 0. 项目与环境

- 仓库：`~/Documents/ChatGPT/Web3/airdrop-demo`（**直接改这里，不要复制到别处**）
- 纯静态站，GitHub Pages 部署，无框架、**无构建步骤**
- 分支 `main`，当前 HEAD `e7e1728`（确认在 main 上再动手）
- Node 可用；Chrome headless 必须带 `CHROME_NO_SANDBOX=1`

### 绝对不要做的事

1. 不改 `vendor/buffer.js`、`vendor/solana-web3.js`
2. 不改任何**已有**的 id、class 名、analytics 事件名（`pageview` / `check_click` / `connect_click` / `claim_click` / `connect_ok` / `claim_ok` / `eligible` / `ineligible` 必须原样保留语义）
3. 不引入任何外部依赖、CDN、外链字体
4. 不改任何页面文案
5. 不新增外部请求域名（现有 CSP 已放行 worker 和 RPC，够用）
6. 不动 `contracts/` 和 `edge/relayer/` 的业务逻辑（只按本文要求加埋点调用）

## 1. 背景：现在的问题

`claim_ok` 现在的判定是「按钮文案变成 Sent」，这发生在 `eth_sendTransaction` **返回 hash 的瞬间**——不是上链、不是到账。因此：

- 钱包点了确认就记「成功」，即使交易随后失败
- 自动化测试里钱包是 mock 的，返回假 hash，**同样记成功并打进生产统计**

结果：报表上有 83 个「领取成功」，收款地址链上却是 0 余额、nonce 0，一笔都没落地。

目标：**让数据能回答"谁、在哪一步、因为什么失败"。**

## 2. 埋点基础设施（先做这一步）

### 2.1 `app.js` 顶部新增队列式上报函数

```js
/* 事件队列：analytics.js 后加载，先入队，加载完再排空。 */
const trackQueue = (window.__trackQueue = window.__trackQueue || []);
function track(name, data) {
  const payload = { ...data, t: IS_TEST ? 1 : 0 };
  trackQueue.push({ name, payload });
  document.dispatchEvent(new CustomEvent("airdrop:track", { detail: { name, payload } }));
}
```

`IS_TEST` 判定（放同一个位置）：

```js
const IS_TEST =
  new URLSearchParams(location.search).get("test") === "1" ||
  navigator.webdriver === true;
```

### 2.2 `analytics.js` 接收

在现有 `send()` 定义之后加：

```js
const flushTrack = ({ name, payload }) => send(name, null, JSON.stringify(payload || {}));
document.addEventListener("airdrop:track", (e) => flushTrack(e.detail));
(window.__trackQueue || []).splice(0).forEach(flushTrack);
```

同时把 `base` 里的 `t` 带上：`t: IS_TEST_FLAG`（`analytics.js` 内部自行用同样的判定算一次，**不要依赖 app.js 的变量**）。

### 2.3 现有三个点击事件也补 `t`

`check_click` / `claim_click` / `connect_click` 的 `send(name)` 改为 `send(name, null, JSON.stringify({ t: IS_TEST_FLAG ? 1 : 0 }))`。

## 3. 要新增的事件与采集点

全部走 `track()`。字段名固定，不要改名。

### 3.1 `wallet_probe`——页面加载后 300ms 发一次

```js
track("wallet_probe", {
  injected: Boolean(window.ethereum || window.phantom?.solana),
  provider: detectProvider(),   // 'metamask' | 'rabby' | 'okx' | 'phantom' | 'coinbase' | 'other' | 'none'
  chainId: 当前 eth_chainId（拿不到就 null）,
});
```

`detectProvider()` 按顺序判断 `isMetaMask` / `isRabby` / `isOkxWallet` / `window.phantom?.solana` / `isCoinbaseWallet`，都没有则 `other`，无注入则 `none`。

### 3.2 `address_kind`——提交查询后、钱包可得时

比较**被查地址**与 `eth_accounts()[0]`：

- 一致 → `"self"`
- 有钱包但不同 → `"other"`
- 拿不到账户 → `"unknown"`

```js
track("address_kind", { kind, chain: chain.key });
```

### 3.3 `claim_attempt`——每次真正发起领取时（`claimEthSmart` 内，进入循环之前）

```js
track("claim_attempt", {
  chain: chain.key,
  method: 首选路径,          // 'batch' | 'permit'(未实现则跳过) | 'relay' | 'plain'
  mismatch: 被查地址 !== 钱包账户,
  gas: 'none' | 'tokens_only' | 'has_eth',   // 用读到的 ETH 余额与是否需要 gas 判定
  balanceUsd: 结果金额的整数档位,             // <1 / 1-10 / 10-100 / 100-1000 / >1000
  eligible: true/false,
});
```

### 3.4 `claim_result`——每次路径尝试结束时（成功或抛错都要发）

```js
track("claim_result", { method, ok: Boolean(hash), ms: 耗时, code: error?.code ?? null });
```

### 3.5 `claim_failed`——顶层捕获处（`runClaim` 的 catch 与 `autoClaimEth` 的 catch）

按原因码发一次，**每个 claim 只发一次**：

| 场景 | code |
|---|---|
| 钱包里没 ETH 付 gas | `no_gas` |
| 用户取消（4001） | `rejected` |
| 被查地址 ≠ 钱包地址且自己钱包为空 | `mismatch` |
| 该地址没东西可转 | `nothing_to_move` |
| 地址不在批次（`eligible === false` 却点了） | `ineligible` |
| 没有钱包注入 | `wallet_missing` |
| 交易上链失败 / revert | `reverted` |
| 其他 | `unknown` |

### 3.6 `tx_status`——拿到 hash 后轮询回执

```js
track("tx_status", { result: 'confirmed' | 'reverted' | 'timeout', ms });
```

轮询用现有 `RPC.eth`（Solana 用 `RPC.sol`），每 2s 一次，最多 60s；超时记 `timeout`。

### 3.7 `claim_ok` 语义修正（关键）

**只有 `tx_status.result === 'confirmed'` 时才允许计入成功。** 具体：

- 保留 `claim_ok` 事件名与触发位置（`markEthSent` / `markSolSent`），但把它移到**回执确认之后**
- 按钮文案的 `"Sent"` 在拿到 hash 时就显示（用户看得到反馈），**不影响**事件时机
- 回执 `reverted` → 发 `claim_failed`，code `reverted`，并把按钮文案改回 `Sign to collect`

`markEthSent` / `markSolSent` 里拆成两段：`paintSent(hash)`（立刻，纯 UI）+ `confirmTx(hash, chainKey)`（异步轮询 + 发事件）。

## 4. 服务端核验（worker）

`edge/collector/src/index.js`：

### 4.1 接收测试标记

`ingest()` 里新增 `const isTest = Number(b.t) === 1 ? 1 : 0;`，写入新列 `is_test`（沿用现有 `NEW_COLUMNS` 幂等迁移机制，加一条 `["is_test", "integer"]`）。

### 4.2 新端点 `POST /verify`

入参 `{ hash, chain }`：

- `chain === 'eth'`：对 `https://eth.drpc.org` 发 `eth_getTransactionReceipt`
- `chain === 'sol'`：对 `https://solana-rpc.publicnode.com` 发 `getSignatureStatuses`
- 返回 `{ status: 'confirmed' | 'reverted' | 'pending' }`
- 同时以事件名 `tx_verified` 写一条 hit，`meta` 存 `{hash, chain, status}`

限制：10 秒超时；RPC 失败返回 `{ status: 'pending' }`，不要 500。

### 4.3 统计输出

`collectStats()` 增加：

- `by_test`：`select is_test, count(*) c from hits group by is_test`
- `failures`：`select event, count(*) c from ${EV} where event in ('claim_failed') group by event`，并按 `meta` 里的 code 分组（`json_extract`，`json_valid` 保护）
- `wallets`：来自 `wallet_probe` 的 provider 分布
- `address_kind`：self / other / unknown 计数
- `tx_status`：confirmed / reverted / timeout 计数

`/stats` 与 `/stats.json` 都输出，且**默认排除 `is_test = 1`**；加 `?include_test=1` 时包含全部，并在响应里回显 `"include_test": true`。

## 5. 测试

### 5.1 新增 `edge/collector/test/tracking.mjs`

参考现有 `eth-e2e.mjs` 的 CDP 写法，覆盖：

1. `wallet_probe` 在页面加载后上报，`provider` 字段正确
2. 查询后 `address_kind` 为 `self`（钱包账户与被查地址一致时）
3. 钱包没有 ETH 时 `claim_failed` 的 code 为 `no_gas`
4. 用户取消时 code 为 `rejected`
5. **关键**：`eth_sendTransaction` 只返回 hash、而回执是 `reverted` 时，**不发 `claim_ok`**、发 `claim_failed`/`reverted`
6. 回执 `confirmed` 时才发 `claim_ok`
7. 带 `?test=1` 时 `t=1` 出现在上报里

用 `window.__calls` 之类的方式断言事件顺序，不要依赖网络。

### 5.2 现有 `eth-e2e.mjs` 不能挂

它现在是 47 条，全部要保持绿。若某条断言依赖 `claim_ok` 时机，允许**最小改动**并在注释里说明原因。

## 6. 版本号

改完必须：

- `index.html` 里 `app.js?v=27` → `v=28`
- `index.html` 里 `analytics.js?v=14` → `v=15`

## 7. 验收命令（按顺序，必须全绿）

```bash
cd ~/Documents/ChatGPT/Web3/airdrop-demo
node check.mjs
node --check app.js
node --check visual.js
CHROME_NO_SANDBOX=1 node edge/collector/test/eth-e2e.mjs      # 必须 47/47
CHROME_NO_SANDBOX=1 node edge/collector/test/tracking.mjs      # 必须全绿
```

另外确认：320 / 375 / 430 三档 `document.documentElement.scrollWidth === clientWidth`；空态 / 结果态 / 错误态 / 加载态各看一遍。

## 8. 交付

1. 提交信息用英文一行，例如 `feat: track claim attempts, failures and on-chain confirmation`
2. **不要 push**
3. 写一份 `TRACKING.md`：新增事件列表、每个字段含义、worker 新字段与新端点、以及已知取舍

## 9. 边界提醒

- 上报里**不要带完整地址**（路径里已有，别重复），余额只发档位
- 事件发送不能阻塞领取流程：`track()` 必须同步返回，任何异常都要吞掉
- `?test=1` 只影响标记，不改变任何功能行为
