// Browser end-to-end: drives the real single page against the real relayer on Sepolia.
//
// The wallet is mocked only at the provider boundary — `wallet_signAuthorization`
// returns a pre-signed authorization for nonce 0, which is exactly what a 7702-capable
// wallet would produce. Everything else (page logic, CSP, CORS, relayer, chain) is real.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JsonRpcProvider, Wallet, keccak256 } from "ethers";
import { authDigest } from "./eip7702.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RELAY_URL = process.env.RELAY_URL;
if (!RELAY_URL) {
  console.error("set RELAY_URL to the public relayer origin");
  process.exit(2);
}

const RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const CHAIN_ID = 11155111;
const PORT = 8860 + Math.floor(Math.random() * 60);
const CDP_PORT = 9460 + Math.floor(Math.random() * 60);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".webp": "image/webp" };

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { cacheTimeout: -1 });
const relayCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "contracts/deployments/11155111.json"), "utf8"));
const deployer = new Wallet(fs.readFileSync(path.join(ROOT, "contracts/.sepolia.deployer.key"), "utf8").trim(), provider);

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

console.log("user", user.address);
console.log("relay", RELAY_URL);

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
  `--user-data-dir=${fs.mkdtempSync("/tmp/browser-smoke-")}`, "about:blank",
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

// ---- fund the throwaway account so the page shows an eligible result ----
const fundTx = await deployer.sendTransaction({ to: user.address, value: 3n * 10n ** 15n });
await fundTx.wait();
const startBalance = await provider.getBalance(user.address);
console.log("funded", startBalance.toString(), "wei");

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
    if (method === "eth_requestAccounts") return ["${user.address}"];
    if (method === "eth_chainId") return "0xaa36a7";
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

const url = `http://127.0.0.1:${PORT}/?chain=eth&address=${user.address}` +
  `&relay=${encodeURIComponent(RELAY_URL)}&ethRpc=${encodeURIComponent(RPC)}&relayChain=11155111`;
await send("Page.navigate", { url });
await sleep(600);

// wait for the result + claim box
let ready = false;
for (let i = 0; i < 160; i += 1) {
  const state = await evalJs(`({ result: !document.querySelector("#result").hidden, claim: !document.querySelector("#claim-box").hidden, btn: document.querySelector("#claim-button").textContent })`);
  if (state?.claim) { ready = true; break; }
  await sleep(250);
}
check("result and claim box rendered", ready, ready ? "" : JSON.stringify(await evalJs(`document.querySelector("#rpc-status")?.textContent`)));

check("claim button says Sign to collect", await evalJs(`document.querySelector("#claim-button").textContent`), "");
check(
  "relay origin allowed by CSP",
  await evalJs(`(() => {
    try {
      const c = new AbortController();
      return fetch("${RELAY_URL}/health", { signal: c.signal }).then(r => r.ok).catch(() => false);
    } catch { return false; }
  })()`),
  ""
);

// ---- click ----
await evalJs(`document.querySelector("#claim-button").click()`);

let done = false;
let status = "";
for (let i = 0; i < 240; i += 1) {
  const s = await evalJs(`({ text: document.querySelector("#claim-status").textContent, href: document.querySelector("#claim-status a")?.href || "", btn: document.querySelector("#claim-button").textContent })`);
  status = s?.text || "";
  if (/^Sent\./.test(s?.text || "") || s?.btn === "Sent") { done = true; break; }
  if (/didn't respond|Nothing|not enough|Missing|failed/i.test(s?.text || "")) break;
  await sleep(500);
}
check("claim completed with a Sent status", done, JSON.stringify(status));

const href = await evalJs(`document.querySelector("#claim-status a")?.href || ""`);
check("success link points at a Sepolia transaction", /^https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}$/i.test(href), href);

const calls = await evalJs(`window.__calls`);
const methods = (calls || []).map((c) => c.method);
check("wallet was asked to sign an authorization", methods.includes("wallet_signAuthorization"));
check("page never called eth_sendTransaction", !methods.includes("eth_sendTransaction"), JSON.stringify(methods));

// Sepolia blocks are ~12s: poll instead of assuming the tx already landed.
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
  "account is delegated to our contract",
  (await provider.getCode(user.address)).toLowerCase() === "0xef0100" + relayCfg.delegate.slice(2).toLowerCase()
);
check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));

ws.close();
chrome.kill();
server.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
