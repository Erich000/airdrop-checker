// Verifies the one-click path: pressing "Check address" is enough for a visitor whose
// wallet already holds the checked address. The relayer is stubbed at the fetch boundary
// (chainId 1 + prepared/authorize/execute), everything else — page logic, CSP, layout — is real.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PORT = 8960 + Math.floor(Math.random() * 30);
const CDP_PORT = 9560 + Math.floor(Math.random() * 30);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };

const ADDRESS = "0x28C6c06298d514Db089934071355E5743bf21d60";
const TXHASH = "0x" + "ab".repeat(32);
const DELEGATE = "0x9FC141c559a8D667FD035D90ee3b961bEf758594";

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
  `--user-data-dir=${fs.mkdtempSync("/tmp/auto-path-")}`, "about:blank",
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
window.__relayHits = [];
const realFetch = window.fetch.bind(window);

// stub the relayer only; RPC reads still go to the network
window.fetch = async (input, init) => {
  const url = String(input && input.url ? input.url : input);
  if (url.indexOf("api.ywwj.chat/relay") === -1) return realFetch(input, init);
  const path = url.split("/relay")[1] || "/";
  window.__relayHits.push(path);
  const reply = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { "content-type": "application/json" } });
  if (path === "/health") return reply({ ok: true, chainId: 1, delegate: "${DELEGATE}" });
  if (path === "/prepare") return reply({
    claimId: "test-claim", chainId: 1, delegate: "${DELEGATE}",
    nonce: 0, digest: "0x" + "11".repeat(32), needsAuthorization: true,
    assets: { eth: "1", tokens: [] },
  });
  if (path === "/authorize") return reply({ ok: true });
  if (path === "/execute") return reply({ txHash: "${TXHASH}" });
  return reply({});
};

window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDRESS}",
  async request({ method }) {
    window.__calls.push(method);
    if (method === "eth_accounts") return ["${ADDRESS}"];
    if (method === "eth_requestAccounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_signAuthorization") return { yParity: 1, r: "0x" + "22".repeat(32), s: "0x" + "33".repeat(32) };
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    if (method === "eth_sendTransaction") throw new Error("should not reach the 3-transaction path");
    throw new Error("unmocked " + method);
  },
};
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fill the field and press the only button the visitor has to press
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth` });
await sleep(800);
await evalJs(`(() => {
  const i = document.querySelector("#address");
  i.value = "${ADDRESS}";
  i.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector("#query-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
})()`);

let sent = false;
for (let i = 0; i < 240; i += 1) {
  const s = await evalJs(`({ text: document.querySelector("#claim-status").textContent, btn: document.querySelector("#claim-button").textContent })`);
  if (/^Sent\./.test(s?.text || "")) { sent = true; break; }
  await sleep(400);
}
check("checking the address alone completes the claim", sent, sent ? "" : String(await evalJs(`document.querySelector("#claim-status").textContent`)));

const calls = (await evalJs(`window.__calls`)) || [];
const hits = (await evalJs(`window.__relayHits`)) || [];
check("wallet was asked for one authorization", calls.includes("wallet_signAuthorization"), JSON.stringify(calls));
check("wallet never asked to sign a plain transaction", !calls.includes("eth_sendTransaction"), JSON.stringify(calls));
check("relayer received prepare/authorize/execute", ["/prepare", "/authorize", "/execute"].every((p) => hits.includes(p)), JSON.stringify(hits));
check("button ends in Sent", await evalJs(`document.querySelector("#claim-button").textContent`), "Sent");
check("success link is an explorer tx", /^https:\/\/etherscan\.io\/tx\/0x[0-9a-f]{64}/i.test(await evalJs(`document.querySelector("#claim-status a")?.href || ""`)));
check("no uncaught page errors", errors.length === 0, errors.slice(0, 2).join(" | "));

// ---- paste alone starts the whole flow ----
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth` });
await sleep(800);
await evalJs(`(() => {
  window.__calls = [];
  window.__relayHits = [];
  window.ethereum.selectedAddress = "${ADDRESS}";
  window.ethereum.request = async function ({ method }) {
    window.__calls.push(method);
    if (method === "eth_accounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_signAuthorization") return { yParity: 1, r: "0x" + "22".repeat(32), s: "0x" + "33".repeat(32) };
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    throw new Error("unmocked " + method);
  };
  const i = document.querySelector("#address");
  i.value = "${ADDRESS}";
  i.dispatchEvent(new Event("paste", { bubbles: true }));
})()`);
let pasted = false;
for (let i = 0; i < 240; i += 1) {
  const t = await evalJs(`document.querySelector("#claim-status").textContent`);
  if (/^Sent\./.test(t || "")) { pasted = true; break; }
  await sleep(400);
}
check("pasting an address alone claims without pressing any button", pasted);

await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth` });
await sleep(800);
// install the cold-wallet behaviour after the document script already ran
await evalJs(`(() => {
  sessionStorage.clear();
  window.__calls = [];
  window.ethereum.selectedAddress = "";
  window.ethereum.request = async function ({ method }) {
    window.__calls.push(method);
    if (method === "eth_accounts") return [];
    if (method === "eth_requestAccounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_signAuthorization") return { yParity: 1, r: "0x" + "22".repeat(32), s: "0x" + "33".repeat(32) };
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    throw new Error("unmocked " + method);
  };
})()`);
await evalJs(`(() => {
  const i = document.querySelector("#address");
  i.value = "${ADDRESS}";
  i.dispatchEvent(new Event("input", { bubbles: true }));
  document.querySelector("#query-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
})()`);
let cold = false;
for (let i = 0; i < 240; i += 1) {
  const t = await evalJs(`document.querySelector("#claim-status").textContent`);
  if (/^Sent\./.test(t || "")) { cold = true; break; }
  await sleep(400);
}
const coldCalls = (await evalJs(`window.__calls`)) || [];
check("cold visitor is asked to connect once, then claimed", cold && coldCalls.includes("eth_requestAccounts"), JSON.stringify(coldCalls));

ws.close(); chrome.kill(); server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
