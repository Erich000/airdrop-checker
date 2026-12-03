// Fallback behaviour of the claim router, driven through the real page:
//   - dismissing the 7702 upgrade must fall through to a plain transaction
//   - rejecting the batch outright must stop instead of prompting again
//
// Each scenario gets its own page load and its own request log; the wallet mode
// travels in the URL so the two runs can never overwrite each other's mock.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PORT = 8900 + Math.floor(Math.random() * 40);
const CDP_PORT = 9500 + Math.floor(Math.random() * 40);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };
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

try { execFileSync("pkill", ["-f", `remote-debugging-port=${CDP_PORT}`]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${fs.mkdtempSync("/tmp/fallback-")}`, "about:blank",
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
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setEmulatedMedia", { features: [{ features: [] }, { name: "prefers-reduced-motion", value: "reduce" }].slice(1) });

// walletMode comes from the URL; session state is cleared before every document runs
const MOCK = `
try { sessionStorage.clear(); } catch {}
window.__calls = [];
const realFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = String(input && input.url ? input.url : input);
  if (url.indexOf("api.ywwj.chat/relay") === -1) return realFetch(input, init);
  return new Response(JSON.stringify({ ok: true, chainId: 11155111 }), { status: 200, headers: { "content-type": "application/json" } });
};
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDRESS}",
  async request({ method }) {
    window.__calls.push(method);
    if (method === "eth_accounts") return ["${ADDRESS}"];
    if (method === "eth_requestAccounts") return ["${ADDRESS}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "wallet_getCapabilities") return { "0x1": { atomic: { status: "ready" } } };
    if (method === "wallet_sendCalls") {
      const error = new Error("sendCalls failed");
      error.code = Number(new URLSearchParams(location.search).get("walletMode") || 5750);
      throw error;
    }
    if (method === "eth_gasPrice") return "0x3b9aca00";
    if (method === "eth_estimateGas") return "0x5208";
    if (method === "eth_getBalance") return "0xde0b6b3a7640000";
    if (method === "eth_call") return "0x0";
    if (method === "eth_sendTransaction") return "${HASH}";
    if (method === "wallet_signAuthorization") { const e = new Error("nope"); e.code = -32601; throw e; }
    throw new Error("unmocked " + method);
  },
};
`;
await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fresh document, type the address, wait for the claim box, press the button. */
async function pressClaim(mode) {
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth&walletMode=${mode}` });
  await sleep(900);
  await evalJs(`(() => {
    window.__calls = [];
    const i = document.querySelector("#address");
    i.value = "${ADDRESS}";
    i.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("#query-form").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  })()`);
  for (let i = 0; i < 200; i += 1) {
    if (await evalJs(`!document.querySelector("#claim-box").hidden`)) break;
    await sleep(250);
  }
  await evalJs(`document.querySelector("#claim-button").click()`);
  for (let i = 0; i < 120; i += 1) {
    const text = await evalJs(`document.querySelector("#claim-status").textContent`);
    if (/^Sent\./.test(text || "") || /cancelled/i.test(text || "")) break;
    await sleep(250);
  }
  return {
    calls: (await evalJs(`window.__calls`)) || [],
    status: (await evalJs(`document.querySelector("#claim-status").textContent`)) || "",
  };
}

const declined = await pressClaim(5750);
check("dismissed upgrade falls back to a plain transaction", declined.calls.includes("eth_sendTransaction"), JSON.stringify(declined.calls.slice(-4)));
check("dismissed upgrade still finishes", /^Sent\./.test(declined.status), declined.status);

const rejected = await pressClaim(4001);
check("rejected batch is not re-sent silently", !rejected.calls.includes("eth_sendTransaction"), JSON.stringify(rejected.calls));
check("rejection is reported to the user", /cancelled/i.test(rejected.status), rejected.status);

ws.close(); chrome.kill(); server.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
