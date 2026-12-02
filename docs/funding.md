# 充值指南（两笔，各自独立）

两个钱包都是本次新生成的一次性地址，私钥只在本机 `contracts/.mainnet.*.key`
（已 gitignore）。**不要重复使用你的主钱包地址。**

## 一、主网 ETH（用于部署合约 + 代付 gas）

地址：

```
0xE10D0DF8175C9965a2E0B5E3B6F765Bf4ac3691c
```

金额：**0.002 ETH 起**（当前 gas 下部署约 $0.13，其余可跑 50+ 笔领取）。
上限建议 0.005 ETH；不要一次放太多，热钱包余额越少越安全。

### 方式 A：交易所提币

1. 交易所 → 资产 → ETH → 提币
2. 地址粘贴上面的 0x 地址
3. **网络必须选 Ethereum（ERC20 / ETH 主网）**
   - 不要 BSC/BEP20、不要 Tron、不要 Arbitrum/Optimism/Base
   - 不要 Sepolia（那是测试网，主网收不到）
4. 数量 0.002（若最低提币额更高，按交易所下限）
5. 提交并完成验证

### 方式 B：自己的钱包转

1. 钱包网络切到 **Ethereum Mainnet**
2. 发送 → 粘贴地址 → 金额 0.002 → 确认

### 到账确认

```bash
cd ~/Documents/ChatGPT/Web3/airdrop-demo
export PATH="/opt/homebrew/bin:$PATH"
cast balance 0xE10D0DF8175C9965a2E0B5E3B6F765Bf4ac3691c \
  --rpc-url https://ethereum-rpc.publicnode.com --ether
```

## 二、Solana SOL（用于代付手续费，可选）

只有要开启「没有 SOL 也能领取」时才需要。金额 **0.05 SOL 起**即可跑很多笔；
每笔手续费约 0.000005 SOL，新建代币账户租金约 0.00203928 SOL（由赞助方承担）。

地址会在开启时由服务器生成并告知，**不要用主网 ETH 地址**。

### 方式 A：交易所提币

1. 提币 → SOL
2. 地址填服务器给出的 Solana 地址
3. **网络选 Solana（SOL）**
4. 数量 0.05

### 方式 B：Phantom 等钱包转

1. 网络选 Solana Mainnet
2. 发送 → 粘贴地址 → 0.05 → 确认

## 三、到账后告诉我，我执行

1. `contracts/deploy-mainnet.sh` 部署（收款方固定 0x9FC141c559a8D667FD035D90ee3b961bEf758594）
2. 写 `contracts/deployments/1.json`
3. 用 `.env.mainnet` 重启容器，`/health` 应返回 `chainId: 1`
4. 前端链门禁自动放行，EIP-7702 路径启用
5. 若要开 Solana 赞助：在 `.env` 加 `SOL_RPC` / `SOL_RELAYER_KEY` / `SOL_CLUSTER=mainnet`，重启容器
6. 跑全套验证：sepolia-smoke 改名后的主网冒烟、browser-smoke、batch-path、sol-sponsor

## 常见坑

- 交易所提币到新地址通常需要「地址白名单」或二次验证，第一次会慢一点。
- 最低提币额可能高于建议金额，按交易所要求来，多出的钱留在钱包里也没关系。
- 转账网络选错是最常见损失原因；确认页面上写的是 **Ethereum** 或 **Solana**。
- 到账前不要提前让我部署，脚本会因余额为 0 直接退出（这是有意的保护）。
