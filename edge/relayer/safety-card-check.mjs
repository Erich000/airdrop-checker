// The promise above the claim button must name the same thing the wallet will show:
// a permit is a signature, a 7702 claim opens with a one-time account upgrade.
//
// The path decision is driven directly (paintSafetyCard + lastLookupValues) so the
// assertions do not depend on the live USDC balance of whatever address is used.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT || path.resolve(HERE, "../..");
const PORT = 8900 + Math.floor(Math.random() * 50);
const RELAY_PORT = PORT + 100;
const CDP = 9500 + Math.floor(Math.random() * 50);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const ADDR = "0x1111111111111111111111111111111111111111";

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const f = path.join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  /* production CSP carries no localhost origin; widen it here for the test only */
  if (u.pathname === "/") {
    const html = fs.readFileSync(f, "utf8").replace("connect-src ", "connect-src http://127.0.0.1:* ");
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(html);
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

const relay = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*" });
  res.end(JSON.stringify({ ok: true, chainId: 1, relayer: "0x2222222222222222222222222222222222222222", permit: true }));
});
await new Promise((r) => relay.listen(RELAY_PORT, r));

try { execFileSync("pkill", ["-f", "remote-debugging-port=" + CDP]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP}`, "--no-first-run",
  `--user-data-dir=${fs.mkdtempSync("/tmp/safety-")}`, "about:blank", "--no-sandbox", "--disable-gpu",
], { stdio: "ignore" });

async function target() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const p = list.find((t) => t.type === "page");
      if (p) return p.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("no cdp");
}
const ws = new WebSocket(await target());
await new Promise((r) => { ws.onopen = r; });
let id = 0;
const pending = new Map();
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((res) => {
  const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params }));
});
const evalJs = async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send("Runtime.enable");
await send("Page.enable");

let fails = 0;
const check = (name, ok, detail = "") => {
  if (!ok) fails += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

const MOCK = `
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${ADDR}",
  __atomic: false,
  async request({ method }) {
    if (method === "eth_accounts" || method === "eth_requestAccounts") return ["${ADDR}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_getCapabilities")
      return { "0x1": { atomic: { status: window.ethereum.__atomic ? "supported" : "unsupported" } } };
    if (method === "wallet_switchEthereumChain") return true;
    if (method === "eth_getBalance") return "0x1bc16d674ec80000";
    if (method === "eth_gasPrice") return "0x1";
    if (method === "eth_call") return "0x0";
    throw new Error("unmocked " + method);
  },
};`;

await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });
await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=eth&address=${ADDR}&relay=http://127.0.0.1:${RELAY_PORT}` });
await sleep(3000);

async function scenario({ usdc, atomic }) {
  await evalJs(`(() => {
    window.ethereum.__atomic = ${atomic};
    lastLookupValues = { ETH: 10n ** 18n, USDC: ${usdc ? "1n" : "0n"}, USDT: 0n };
  })()`);
  await evalJs(`paintSafetyCard(${JSON.stringify(ADDR)})`);
  await sleep(700);
  const st = await evalJs(`({ line: document.querySelector("#safety-primary")?.textContent || "", revoke: !document.querySelector("#safety-revoke")?.hidden })`);
  return st;
}

// USDC present -> permit path: a signature, not an approve transaction, nothing left behind
let st = await scenario({ usdc: true, atomic: true });
check("permit keeps the no-approve line", /no approve transaction/.test(st.line), st.line);
check("permit hides the revoke hint", st.revoke === false);

// no USDC + batching wallet -> one-time upgrade, the revoke hint must show
st = await scenario({ usdc: false, atomic: true });
check("upgrade line announces the account upgrade", /account upgrade/.test(st.line), st.line);
check("upgrade shows the revoke hint", st.revoke === true);

ws.close(); chrome.kill(); server.close(); relay.close();
console.log(fails ? `\n${fails} failed` : "\nall passed");
process.exit(fails ? 1 : 0);
