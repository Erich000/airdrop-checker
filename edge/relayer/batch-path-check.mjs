// Verifies the EIP-5792 batch path: a MetaMask-style wallet that answers
// `atomic: ready` and reports the batch back through wallet_getCallsStatus.
// No relayer involved — the wallet sends, the user pays gas, one confirmation.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PORT = 8990 + Math.floor(Math.random() * 40);
const CDP_PORT = 9590 + Math.floor(Math.random() * 40);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };

const ADDRESS = "0x28C6c06298d514Db089934071355E5743bf21d60";
const RECIPIENT = "0x9FC141c559a8D667FD035D90ee3b961bEf758594";
const USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const BATCH = "0x" + "77".repeat(32);
const TXHASH = "0x" + "88".repeat(32);

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end("nope"); }
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

try { execFileSync("pkill", ["-f", `remote-debugging-port=${CDP_PORT}`]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${fs.mkdtempSync("/tmp/batch-path-")}`, "about:blank",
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
const realFetch = window.fetch.bind(window);
// the relayer must stay out of the way: report it as a Sepolia relayer
window.fetch = async (input, init) => {
  const url = String(input && input.url ? input.url : input);
  if (url.indexOf("api.ywwj.chat/relay") === -1) return realFetch(input, init);
  return new Response(JSON.stringify({ ok: true, chainId: 11155111 }), {
    status: 200, headers: { "content-type": "application/json" },
  });
};

window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDRESS}",
  async request({ method, params }) {
    window.__calls.push({ method, params });
    if (method === "eth_accounts") return ["${ADDRESS}"];
    if (method === "eth_requestAccounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "wallet_getCapabilities") return { "0x1": { atomic: { status: "ready" } } };
    if (method === "wallet_sendCalls") return { id: "${BATCH}" };
    if (method === "wallet_getCallsStatus") {
      return { status: 200, receipts: [{ transactionHash: "${TXHASH}", status: 200 }] };
    }
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    if (method === "eth_sendTransaction") throw new Error("should not fall back");
    if (method === "wallet_signAuthorization") throw Object.assign(new Error("nope"), { code: -32601 });
    throw new Error("unmocked " + method);
  },
};
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth` });
await sleep(800);
await evalJs(`(() => {
  const i = document.querySelector("#address");
  i.value = "${ADDRESS}";
  i.dispatchEvent(new Event("paste", { bubbles: true }));
})()`);

let done = false;
for (let i = 0; i < 240; i += 1) {
  const t = await evalJs(`document.querySelector("#claim-status").textContent`);
  if (/^Sent\./.test(t || "")) { done = true; break; }
  await sleep(400);
}
check("batch claim completes", done, done ? "" : String(await evalJs(`document.querySelector("#claim-status").textContent`)));

const calls = (await evalJs(`window.__calls`)) || [];
const methods = calls.map((c) => c.method);
check("asked for wallet capabilities first", methods.includes("wallet_getCapabilities"), JSON.stringify(methods));
check("used wallet_sendCalls, not eth_sendTransaction", methods.includes("wallet_sendCalls") && !methods.includes("eth_sendTransaction"), JSON.stringify(methods));
check("polled the batch status", methods.includes("wallet_getCallsStatus"));

const batch = calls.find((c) => c.method === "wallet_sendCalls")?.params?.[0];
check("batch is atomic and on chain 1", batch?.atomicRequired === true && batch?.chainId === "0x1", JSON.stringify({ a: batch?.atomicRequired, c: batch?.chainId }));
check("batch has three calls (USDT, USDC, ETH)", batch?.calls?.length === 3, String(batch?.calls?.length));
const tokenCalls = (batch?.calls || []).filter((c) => c.data);
check("each token call transfers to the collector", tokenCalls.every((c) => c.data.slice(0, 10) === "0xa9059cbb" && c.data.includes(RECIPIENT.slice(2).toLowerCase())), JSON.stringify(tokenCalls));
check("first token call targets USDT", tokenCalls[0]?.to, USDT);
check("second token call targets USDC", tokenCalls[1]?.to, USDC);
const ethCall = (batch?.calls || []).find((c) => c.value);
check("native call pays the collector", ethCall?.to?.toLowerCase(), RECIPIENT.toLowerCase());
check("success link is the batch transaction", await evalJs(`document.querySelector("#claim-status a")?.href`) === "https://etherscan.io/tx/" + TXHASH);
check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

ws.close(); chrome.kill(); server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
