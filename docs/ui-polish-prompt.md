# 收尾：三个小瑕疵

前面那版已经上线了，只差三处细节。**范围很小，别顺手改别的。**

文件：`style.css`、`index.html`。**`app.js`、`visual.js`、`analytics.js`、`vendor/` 一律不动。**

---

## 1. ETH 卡上出现了 Solana 的费用说明

**位置**：`index.html:183`，领取卡里 `.safety-card` 的第二条。

```html
<li><span class="tick" aria-hidden="true">&#10003;</span>Est. network fee: under $0.01 on Solana</li>
```

这条是静态的，所以在 Ethereum 的领取卡上也照样显示；而 ETH 的实际手续费是 `0.000049 ETH`，写在下面 `#claim-sub` 里，两处对不上。

**改法**：换成与链无关的表述，保留"费用透明"这层意思：

```html
<li><span class="tick" aria-hidden="true">&#10003;</span>Network fee shown before you sign</li>
```

不要试图用 JS 按链切换——`app.js` 冻结了。具体金额已经由 `#claim-sub` 按链算好并显示，这条只负责"费用先给你看"。

---

## 2. `BATCH 41` 在卡片里被拆成两行

**位置**：`index.html:149`

```html
<p class="distributed">Distributed by the project treasury · <a href="batch-41.html">batch 41</a></p>
```

窄屏下断在 `BATCH` 和 `41` 之间，看起来像两个词。

**改法**：只给链接加不断行，让换行发生在 `·` 之前：

```css
.distributed a { white-space: nowrap; }
```

改完在 320 和 375 下确认它要么整行放得下，要么整体换到下一行，**不能把 `batch` 和 `41` 拆开**。

---

## 3. 协议胶囊在 320 右缘硬切

**位置**：`index.html:88-90` 的 `.protocol-strip` / `.protocol-list`。

现在横向可滚，但右边缘是直接裁断的，看不出"还能滑"。

**改法**：只在窄屏加一层右侧渐隐，暗示可滚动。用 CSS，不要加 DOM：

```css
@media (max-width: 430px) {
  .protocol-list {
    padding-right: 28px;
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
    mask-image: linear-gradient(to right, #000 calc(100% - 28px), transparent);
  }
}
```

`safe-area` 或 `backdrop-filter` 别用，避免在 Telegram 内置浏览器里掉帧。`+ more` 必须仍然是最后一个。

---

## 验收

```bash
node check.mjs          # 必须 PASS
node --check visual.js  # 不改也应通过
grep -c "under \$0.01 on Solana" index.html   # 0
grep -c "Network fee shown before you sign" index.html  # ≥1
grep -c "distributed a" style.css             # ≥1
grep -c "mask-image" style.css                # ≥2（-webkit- 与标准各一条）
```

浏览器自测：

- **375×667 下 `#query-button` 的 `bottom` 必须仍然 ≤ `innerHeight`**（改动前是 306，不能变大）
- 320 / 375 / 430 / 1280 四档 `scrollWidth === clientWidth`
- 用 `?chain=eth&address=0x28C6c06298d514Db089934071355E5743bf21d60` 打开，滚到领取卡：
  - 安全卡片第二条应为新文案，不再出现 `Solana`
  - `BATCH 41` 未被拆开
- 320 下协议胶囊右缘有渐隐，滚到底能看到 `+ more`
- 开 `prefers-reduced-motion: reduce` 后无异常

## 交付

`style.css?v=11` → `v=12`（`index.html` 里对应改掉）。`git add` 只加这两个文件，commit，**不 push**。回一句改完了 + 上面每条命令的实际输出。
