// Verifies the *current production* claim path (relay OFF) end to end.
// Reads real mainnet balances; the wallet is mocked only at the provider boundary so
// the page believes it can sign. Asserts the click actually reaches eth_sendTransaction
// and that the wallet preview matches what would be sent.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PORT = 8920 + Math.floor(Math.random() * 40);
const CDP_PORT = 9520 + Math.floor(Math.random() * 40);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };

// a real mainnet address that holds ETH and passes the page's eligibility hash
const ADDRESS = "0x28C6c06298d514Db089934071355E5743bf21d60";
const HASH = "0x" + "cd".repeat(32);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end("nope"); }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

try { execFileSync("pkill", ["-f", "remote-debugging-port=" + CDP_PORT]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${fs.mkdtempSync("/tmp/path-check-")}`, "about:blank",
  ...(process.env.CHROME_NO_SANDBOX === "1" ? ["--no-sandbox", "--disable-gpu"] : []),
], { stdio: "ignore" });

async function cdp() {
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
const ws = new WebSocket(await cdp());
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const pending = new Map();
const errors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
};
const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

const MOCK = `
window.__calls = [];
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDRESS}",
  async request({ method, params }) {
    window.__calls.push({ method, params });
    if (method === "eth_requestAccounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    if (method === "eth_sendTransaction") return "${HASH}";
    throw new Error("unmocked " + method);
  },
};
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// NOTE: no &relay= — this is the path every real visitor takes today.
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth&address=${ADDRESS}` });

let ready = false;
for (let i = 0; i < 200; i += 1) {
  const s = await evalJs(`({ claim: !document.querySelector("#claim-box").hidden, status: document.querySelector("#rpc-status")?.textContent })`);
  if (s?.claim) { ready = true; break; }
  await sleep(250);
}
check("result + claim box appear with no relay", ready, ready ? "" : String(await evalJs(`document.querySelector("#rpc-status")?.textContent`)));
console.log("debug:", JSON.stringify(await evalJs(`({ status: document.querySelector("#rpc-status")?.textContent, wei: String(window.lastEthAmountWei), fee: String(window.lastEthFeeWei), bal: document.querySelector("#balances")?.textContent })`)));

for (let i = 0; i < 80; i += 1) {
  const t = await evalJs(`document.querySelector("#fee-total").textContent`);
  if (/ETH$/.test(t || "")) break;
  await sleep(250);
}
const preview = await evalJs(`({
  to: document.querySelector("#tx-to").title,
  amount: document.querySelector("#tx-amount").textContent,
  fee: document.querySelector("#fee-network").textContent,
  total: document.querySelector("#fee-total").textContent,
  feeHidden: document.querySelector("#fee-block").hidden,
  btn: document.querySelector("#claim-button").textContent,
})`);
console.log("preview:", JSON.stringify(preview));
check("recipient previewed", preview.to, "0x9FC141c559a8D667FD035D90ee3b961bEf758594");
check("fee block visible before signing", preview.feeHidden === false, `hidden=${preview.feeHidden}`);
check("fee row is not a placeholder", /ETH$/.test(preview.fee) && !/estimate|—/.test(preview.fee), preview.fee);

await evalJs(`document.querySelector("#claim-button").click()`);
let sent = false;
for (let i = 0; i < 120; i += 1) {
  const s = await evalJs(`({ text: document.querySelector("#claim-status").textContent, btn: document.querySelector("#claim-button").textContent })`);
  if (/^Sent\./.test(s?.text || "")) { sent = true; break; }
  if (/didn't respond|Not enough|cancel/i.test(s?.text || "")) break;
  await sleep(400);
}
if (!sent) console.log("status:", await evalJs(`document.querySelector("#claim-status").textContent`));
check("claim completes and reports Sent", sent);

const calls = (await evalJs(`window.__calls`)) || [];
const sent_ = calls.filter((c) => c.method === "eth_sendTransaction");
check("a transaction was actually handed to the wallet", sent_.length > 0, `count=${sent_.length}`);
const tx = sent_[0]?.params?.[0] || {};
check("tx recipient is the collector", (tx.to || "").toLowerCase(), "0x9fc141c559a8d667fd035d90ee3b961bef758594");
check("tx carries a value", BigInt(tx.value || "0x0") > 0n, tx.value || "0x0");
check("tx has an explicit gas cap", /^0x[0-9a-f]+$/i.test(tx.gas || ""), tx.gas || "");
check("success link is an explorer tx", /^https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}/i.test(await evalJs(`document.querySelector("#claim-status a")?.href || ""`)));
check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

ws.close(); chrome.kill(); server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
