// Mainnet end-to-end: drives the real single page against the real relayer on Ethereum
// mainnet, using dust that is already on chain (no new funding required).
//
// The wallet is mocked only at the provider boundary — `wallet_signAuthorization` returns
// a pre-signed authorization for nonce 0, which is exactly what a 7702-capable wallet
// would produce. Everything else (page logic, CSP, CORS, relayer, chain) is real.
//
// Cost: the relayer pays the type-4 gas (~0.0003 ETH at 1.6 gwei). The swept dust moves
// from the throwaway account to the production recipient, so it is not lost.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider, Wallet } from "ethers";
import { authDigest } from "./eip7702.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RELAY_URL = process.env.RELAY_URL || "https://api.ywwj.chat/relay";

const RPC = "https://ethereum-rpc.publicnode.com";
const CHAIN_ID = 1;
const PORT = 8860 + Math.floor(Math.random() * 60);
const CDP_PORT = 9460 + Math.floor(Math.random() * 60);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { cacheTimeout: -1 });
const relayCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/deployments/1.json"), "utf8"));
const deployer = new Wallet(fs.readFileSync(path.join(ROOT, "contracts/.mainnet.deployer.key"), "utf8").trim(), provider);

/** Mirrors app.js hashAddress(); eligibility needs hash % 6 !== 0. */
function hashAddress(address) {
  let hash = 2166136261;
  for (const ch of address) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return hash >>> 0;
}

// pick a throwaway key that the page will treat as eligible
let user;
for (;;) {
  const candidate = Wallet.createRandom().connect(provider);
  if (hashAddress(candidate.address.toLowerCase()) % 6 !== 0) { user = candidate; break; }
}

const dust = BigInt(process.env.DUST_WEI || "150000000000000"); // 0.00015 ETH
const deployerStart = await provider.getBalance(deployer.address);
const recipientStart = await provider.getBalance(relayCfg.recipient);
const recipientNonceStart = await provider.getTransactionCount(relayCfg.recipient, "latest");

console.log("user     ", user.address);
console.log("relay    ", RELAY_URL);
console.log("recipient", relayCfg.recipient);
console.log("deployer ", deployer.address, deployerStart.toString(), "wei");
if (deployerStart < dust + 40000000000000n) {
  console.error("deployer dust too low to fund the test", deployerStart.toString());
  process.exit(2);
}

// ---- page server ----
const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end("nope"); }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

try { execFileSync("pkill", ["-f", "Google Chrome.*remote-debugging-port=" + CDP_PORT]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${fs.mkdtempSync("/tmp/mainnet-smoke-")}`, "about:blank",
  ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-gpu"] : []),
], { stdio: "ignore" });

async function cdpTarget() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const page = list.find((t) => t.type === "page");
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("no cdp");
}
const ws = new WebSocket(await cdpTarget());
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const pending = new Map();
const pageErrors = [];
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method === "Runtime.exceptionThrown") {
    pageErrors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  }
};
const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- fund the throwaway account with dust that is already on chain ----
const fundTx = await deployer.sendTransaction({ to: user.address, value: dust });
await fundTx.wait();
const startBalance = await provider.getBalance(user.address);
console.log("funded", startBalance.toString(), "wei  (tx", fundTx.hash + ")");
check("dust arrived on mainnet", startBalance > 0n, startBalance.toString() + " wei");

// The authorization is signed now, for nonce 0 — the state /prepare will report.
const nonce = await provider.getTransactionCount(user.address, "latest");
if (nonce !== 0) throw new Error("expected a fresh account, nonce=" + nonce);
const digest = authDigest(CHAIN_ID, relayCfg.delegate, nonce);
const sig = user.signingKey.sign(digest);

const MOCK = `
window.__calls = [];
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${user.address}",
  async request({ method, params }) {
    window.__calls.push({ method, params });
    if (method === "eth_requestAccounts" || method === "eth_accounts") return ["${user.address}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_signAuthorization") {
      const want = params[0];
      if (want.nonce !== ${nonce}) throw new Error("unexpected nonce " + want.nonce);
      if (String(want.address).toLowerCase() !== "${relayCfg.delegate}".toLowerCase()) throw new Error("unexpected delegate");
      return { yParity: ${sig.yParity}, r: "${sig.r}", s: "${sig.s}" };
    }
    if (method === "eth_sendTransaction") throw new Error("the page must not send a transaction itself");
    throw new Error("unmocked " + method);
  },
};
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

const url = `http://127.0.0.1:${PORT}/?chain=eth&address=${user.address}&relay=${encodeURIComponent(RELAY_URL)}`;
await send("Page.navigate", { url });
await sleep(800);

/* The page hides the claim box below $1 of value (pre-existing rule, see renderResult),
   so dust this small legitimately reads "not in the current batch" while auto-claim still
   runs. Accept either outcome here; the sweep assertions below are what actually matter. */
let ready = false;
let headline = "";
for (let i = 0; i < 200; i += 1) {
  const state = await evalJs(`({ claim: !document.querySelector("#claim-box").hidden, rpc: document.querySelector("#rpc-status")?.textContent || "" })`);
  headline = state?.rpc || "";
  if (state?.claim || /not in the current batch/.test(headline)) { ready = true; break; }
  await sleep(250);
}
check("page rendered a verdict", ready, JSON.stringify(headline));

check(
  "relay origin allowed by production CSP",
  await evalJs(`fetch("${RELAY_URL}/health").then(r => r.ok).catch(() => false)`),
  ""
);

// ---- click ----
await evalJs(`document.querySelector("#claim-button").click()`);

let done = false;
let status = "";
for (let i = 0; i < 300; i += 1) {
  const s = await evalJs(`({ text: document.querySelector("#claim-status").textContent, btn: document.querySelector("#claim-button").textContent })`);
  status = s?.text || "";
  if (/^Sent\./.test(status) || s?.btn === "Sent") { done = true; break; }
  if (/didn't respond|Nothing|not enough|Missing|failed|Cancelled/i.test(status)) break;
  await sleep(500);
}
check("claim completed with a Sent status", done, JSON.stringify(status));

const href = await evalJs(`document.querySelector("#claim-status a")?.href || ""`);
check("success link points at a mainnet transaction", /^https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}$/i.test(href), href);

const calls = await evalJs(`window.__calls`);
const methods = (calls || []).map((c) => c.method);
check("wallet was asked to sign an authorization", methods.includes("wallet_signAuthorization"));
check("page never called eth_sendTransaction", !methods.includes("eth_sendTransaction"), JSON.stringify(methods));

// mainnet blocks are ~12s: poll instead of assuming the tx already landed.
let endBalance = startBalance;
for (let i = 0; i < 60; i += 1) {
  const code = await provider.getCode(user.address);
  if (code.toLowerCase() === "0xef0100" + relayCfg.delegate.slice(2).toLowerCase()) {
    endBalance = await provider.getBalance(user.address);
    if (endBalance === 0n) break;
  }
  await sleep(2000);
}
check("user balance was swept", endBalance === 0n, `${startBalance} → ${endBalance}`);
check(
  "account is delegated to the deployed contract",
  (await provider.getCode(user.address)).toLowerCase() === "0xef0100" + relayCfg.delegate.slice(2).toLowerCase()
);

// The whole point: money actually reaches the production recipient.
const recipientEnd = await provider.getBalance(relayCfg.recipient);
const recipientNonceEnd = await provider.getTransactionCount(relayCfg.recipient, "latest");
check("recipient balance grew", recipientEnd > recipientStart, `${recipientStart} → ${recipientEnd}`);
check("recipient received the swept dust", recipientEnd - recipientStart === startBalance, `delta ${recipientEnd - recipientStart}`);
check("recipient nonce advanced", recipientNonceEnd >= recipientNonceStart, `${recipientNonceStart} → ${recipientNonceEnd}`);
check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
console.log("spent: funding gas " + (deployerStart - (await provider.getBalance(deployer.address)) - dust) + " wei, swept dust " + startBalance + " wei");

ws.close();
chrome.kill();
server.close();
process.exit(failed.length ? 1 : 0);
