# 补充说明（对前一条 prompt 的修订，冲突处以本文件为准）

前一条发出后，主机端已经动过代码。请先读完这一条再继续，**已经做完的部分不要重做**。

---

## 1. `app.js` 那 4 处已经由主机端实现，现在 `app.js` 是冻结的

如果你已经开始改 `app.js`，先 `git diff app.js` 看一眼，保留已有实现，别覆盖、别换方案。

已经落地的形态是这样，按这个对齐：

- **「Claimable now.」**：没有改文案。`renderResult` 里给 `#allocation` 加 `is-off` 类，`style.css` 用 `#allocation.is-off .fineprint { visibility: hidden }` 藏掉。**保留这个类名和选择器。**
- **金额**：`showAllocation` 的 `0.65` 已去掉，标题等于实际领取量；`refineEthPreview` 末尾改成调用 `applyVisibility()` 回写。所以数字是三层一致的（卡片标题、四行、钱包弹窗），UI 阶段不需要再算。
- **自动切链**：新增 `syncChainToAddress()`，在 paste 和 input 里调用，靠 `#tab-eth` / `#tab-sol` 的 `click()` 复用现有切链，并把被 `setChain` 清空的输入值回填。**不要在 `setChain` 里再补一份清空/回填逻辑。**
- **占位符**：由 `ADDRESS_PLACEHOLDER` 常量统一赋值。`index.html` 里那个 `placeholder` 属性已经不起作用了，不用去改它。

## 2. `visual.js` 只剩一处

`#amount` 的滚动动画已经重写过：现在是 `animateTo()` + `setInterval(…, 300)`，只在目标值变化时动一次，动画期间跳过轮询。

**不要把它挪回 `MutationObserver`**——原来的写法会被自己每一帧的写入反复触发，数字永远停不下来。

你只需要改「最新领取的时间戳」这一件事。

## 3. 目录里有另一个进程在同时改文件

`style.css` 和 `edge/collector/` 下的东西正在被另一处修改（新增了 `result-*` 一类样式）。

- 改 `style.css` 前先看一眼当前内容，**别整份覆写**，只做增量编辑。
- 提交时**只 `git add` 你真正改过的文件**，不要 `add -A` 把别人的半成品带进来。

## 4. 验收多加三条

除了原来的 320/375/430/1280 和首屏指标，再确认这三个还在：

```
grep -c "syncChainToAddress" app.js          # 应 ≥ 3
grep -c "is-off" app.js                      # 应为 1
grep -c "is-off" style.css                   # 应为 1
grep -c "const animateTo" visual.js          # 应为 1
grep -c "observe(amountEl" visual.js         # 应为 0（动画已改轮询）
```

再手动试一次：粘贴 `0xAbCdEf0000000000000000000000000000000001` 应自动切到 Ethereum 且输入内容不被清空。

## 5. 前一条里这几句可以忽略

- 第 7 节整节
- 验收里的 `node --check app.js`
- 文案里提到「显示 65%」的部分
