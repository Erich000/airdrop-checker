import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const PORT = 8860;
const CDP_PORT = 9460;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  let file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end("nope"); }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${fs.mkdtempSync("/tmp/tracking-prof-")}`, "about:blank",
  /* Chrome's own sandbox is refused in some managed shells (renderer SIGTRAPs on attach); opt in only there */
  ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-gpu"] : []),
], { stdio: "ignore" });

async function cdpTarget() {
  for (let i = 0; i < 60; i += 1) {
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
await new Promise((r) => (ws.onopen = r));
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  else if (msg.method === "Runtime.consoleAPICalled") console.log("  [page]", msg.params.args.map((a) => a.value ?? a.description).join(" "));
  else if (msg.method === "Runtime.exceptionThrown") console.log("  [page ERR]", msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
};
const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

const ADDRESS = "0xAbCdEf0000000000000000000000000000000001";

/* Wallet mock plus a fetch stub. The stub answers every JSON-RPC POST the page
   makes (balance reads AND receipt polling), so no assertion here depends on
   the network. GET requests (static files, price feed) pass through. */
const INJECT = `
window.__calls = [];
window.__tracks = [];
document.addEventListener("airdrop:track", (e) => {
  window.__tracks.push({ name: e.detail.name, ...e.detail.payload });
});
window.__mode = {
  balance: "0x14D1120D7B160000",   // 1.5 ETH
  gasPrice: "0x3B9ACA00",
  accounts: [],                     // not authorized yet: keeps auto-claim out of the way
  reject: null,
  receipt: null,
};
const HASH = "0x" + "ab".repeat(32);
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDRESS}",
  async request({ method, params }) {
    window.__calls.push({ method, params });
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "eth_requestAccounts") return [this.selectedAddress];
    if (method === "eth_accounts") return window.__mode.accounts;
    if (method === "eth_getBalance") return window.__mode.balance;
    if (method === "eth_gasPrice") return window.__mode.gasPrice;
    if (method === "eth_estimateGas") return "0x5208";
    /* Token reads distinguish contracts so the "tokens but no ETH" case is mockable. */
    if (method === "eth_call") {
      const to = params?.[0]?.to?.toLowerCase();
      if (to === "0xdac17f958d2ee523a2206206994597c13d831ec7") return window.__mode.usdt || "0x0";
      return "0x0";
    }
    if (method === "eth_sendTransaction") {
      if (window.__mode.reject) { const e = new Error("rejected"); e.code = 4001; throw e; }
      return HASH;
    }
    throw new Error("unmocked " + method);
  },
};
const RAW_FETCH = window.fetch.bind(window);
window.fetch = (input, init) => {
  if (init && String(init.method).toUpperCase() === "POST") {
    let body = {};
    try { body = JSON.parse(init.body); } catch {}
    let result;
    if (body.method === "eth_getBalance") result = window.__mode.balance;
    else if (body.method === "eth_call") result = "0x" + "0".repeat(64);
    else if (body.method === "eth_getTransactionReceipt") result = window.__mode.receipt;
    else return Promise.reject(new Error("blocked rpc " + body.method));
    return Promise.resolve(new Response(
      JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
      { status: 200, headers: { "content-type": "application/json" } }
    ));
  }
  return RAW_FETCH(input, init);
};
`;

const results = [];
const check = (name, actual, expected) => {
  const ok = String(actual) === String(expected);
  results.push({ name, ok, actual, expected });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${actual}${ok ? "" : " (expected " + expected + ")"}`);
};

async function waitFor(expr, tries = 120) {
  for (let i = 0; i < tries; i += 1) {
    if (await evalJs(expr)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}
const tracks = () => evalJs(`window.__tracks`);
const names = (list) => list.map((t) => t.name);
const click = () => evalJs(`document.querySelector("#claim-button").click(); true`);
const clearTracks = () => evalJs(`window.__tracks = []; window.__calls = []; true`);

await send("Page.addScriptToEvaluateOnNewDocument", { source: INJECT });
/* Local 404 keeps relay discovery deterministic; no production relayer is contacted. */
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth&address=${ADDRESS}&relay=http://127.0.0.1:${PORT}/relay-off` });
await waitFor(`lastEthAmountWei > 0n && lastEthFeeWei > 0n`);

// ---- 1. wallet_probe fired shortly after load, with the right provider
await waitFor(`window.__tracks.some((t) => t.name === "wallet_probe")`, 40);
const probe = (await tracks()).find((t) => t.name === "wallet_probe") || {};
check("probe injected", probe.injected, true);
check("probe provider metamask", probe.provider, "metamask");
check("probe chainId mainnet", probe.chainId, "0x1");
/* No ?test=1 on this page and headless CDP does not set navigator.webdriver,
   so this beacon is real traffic; the ?test=1 case below proves the flag works. */
check("probe not flagged without test param", probe.t, 0);

// ---- 2. address_kind = self once the lookup ran (accounts empty -> selectedAddress fallback)
await waitFor(`window.__tracks.some((t) => t.name === "address_kind")`, 40);
const kinds = (await tracks()).filter((t) => t.name === "address_kind");
check("address_kind self", kinds[0]?.kind, "self");
check("address_kind chain eth", kinds[0]?.chain, "eth");

// ---- 3. wallet holds tokens but zero ETH for gas -> claim_failed no_gas, no claim_ok
/* Tokens alone cannot pay the fee: steps exist (nothing_to_move stays false)
   but the required fee exceeds the zero balance. */
await evalJs(`window.__mode.balance = "0x0"; window.__mode.usdt = "0x5F5E100"; true`);
await clearTracks();
await click();
await waitFor(`window.__tracks.some((t) => t.name === "claim_failed")`, 40);
let list = await tracks();
const noGas = list.find((t) => t.name === "claim_failed");
check("no gas code", noGas?.code, "no_gas");
check("no gas: no claim_ok", names(list).includes("claim_ok"), false);
check("attempt tracked before failing", list.some((t) => t.name === "claim_attempt"), true);
const attempt = list.find((t) => t.name === "claim_attempt") || {};
check("attempt chain eth", attempt.chain, "eth");
check("attempt mismatch false", attempt.mismatch, false);
check("attempt eligible true", attempt.eligible, true);
check("attempt result row exists", list.some((t) => t.name === "claim_result" && t.ok === false), true);

// ---- 4. user cancels in the wallet -> claim_failed rejected
await evalJs(`window.__mode.balance = "0x14D1120D7B160000"; window.__mode.usdt = "0x0"; window.__mode.reject = true; true`);
await clearTracks();
await click();
await waitFor(`window.__tracks.some((t) => t.name === "claim_failed")`, 40);
list = await tracks();
check("rejected code", list.find((t) => t.name === "claim_failed")?.code, "rejected");
check("rejected: no claim_ok", names(list).includes("claim_ok"), false);

// ---- 5. hash returned but receipt reverts -> claim_failed reverted, claim_ok never fires
await evalJs(`window.__mode.reject = false; window.__mode.receipt = { status: "0x0" }; true`);
await clearTracks();
await click();
await waitFor(`window.__tracks.some((t) => t.name === "tx_status")`, 60);
await new Promise((r) => setTimeout(r, 500));
list = await tracks();
check("reverted tx_status", list.find((t) => t.name === "tx_status")?.result, "reverted");
check("reverted: claim_failed reverted", list.find((t) => t.name === "claim_failed")?.code, "reverted");
check("reverted: claim_ok absent", names(list).includes("claim_ok"), false);
check("reverted: button back to sign", await evalJs(`document.querySelector("#claim-button").textContent`), "Sign to collect");

// ---- 6. receipt confirms -> only then claim_ok
await evalJs(`window.__mode.receipt = { status: "0x1" }; true`);
await clearTracks();
await click();
await waitFor(`window.__tracks.some((t) => t.name === "tx_status")`, 60);
await new Promise((r) => setTimeout(r, 500));
list = await tracks();
check("confirmed tx_status", list.find((t) => t.name === "tx_status")?.result, "confirmed");
check("confirmed: claim_ok fired", list.filter((t) => t.name === "claim_ok").length, 1);
check("confirmed: no claim_failed", names(list).includes("claim_failed"), false);
const ordered = names(list);
check("claim_ok after tx_status", ordered.indexOf("claim_ok") > ordered.indexOf("tx_status"), true);

// ---- 7. explicit ?test=1 keeps every beacon flagged
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth&address=${ADDRESS}&test=1&relay=http://127.0.0.1:${PORT}/relay-off` });
await waitFor(`window.__tracks && window.__tracks.some((t) => t.name === "wallet_probe")`, 60);
list = await tracks();
check("test=1: probe flagged", list.find((t) => t.name === "wallet_probe")?.t, 1);
check("test=1: every event flagged", list.every((t) => t.t === 1), true);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
ws.close();
chrome.kill();
server.close();
process.exit(failed.length ? 1 : 0);
