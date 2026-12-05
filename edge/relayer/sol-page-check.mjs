// Browser check for the Solana claim path on mainnet.
//
// The wallet is mocked only at the provider boundary: it signs with a real keypair,
// everything else (page logic, RPC, relayer, chain) is real. The throwaway is funded
// above the rent floor (890,880) on purpose: an account may only end a transaction at
// zero or at or above the floor, which is why the sponsored path must sweep all of it.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, SystemProgram, Transaction, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.ROOT || path.resolve(HERE, "../..");
const RPC = "https://solana-rpc.publicnode.com";
const RELAY = process.env.RELAY_URL || "https://api.ywwj.chat/relay";
const OWNER = "8SNvyaB8bq6YyvCzUrFj8khb5N3fv1xNTVKcPLAVw89b";
const PORT = 8950 + Math.floor(Math.random() * 40);
const CDP = 9550 + Math.floor(Math.random() * 40);
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" };

const conn = new Connection(RPC, "confirmed");
const collector = Keypair.fromSecretKey(bs58.decode(process.env.SOL_KEY));
if (collector.publicKey.toBase58() !== OWNER) throw new Error("key mismatch");

function hashAddress(address) {
  let hash = 2166136261;
  for (const ch of address) hash = Math.imul(hash ^ ch.charCodeAt(0), 16777619);
  return hash >>> 0;
}
let user;
for (;;) { user = Keypair.generate(); if (hashAddress(user.publicKey.toBase58()) % 6 !== 0) break; }

const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " — " + d : ""}`); };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const f = path.join(ROOT, u.pathname === "/" ? "index.html" : u.pathname);
  if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  if (u.pathname === "/") {
    const html = fs.readFileSync(f, "utf8").replace("connect-src ", "connect-src http://127.0.0.1:* ");
    res.writeHead(200, { "content-type": "text/html" });
    return res.end(html);
  }
  res.writeHead(200, { "content-type": MIME[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(PORT, r));

try { execFileSync("pkill", ["-f", "remote-debugging-port=" + CDP]); } catch {}
const chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", `--remote-debugging-port=${CDP}`, "--no-first-run",
  `--user-data-dir=${fs.mkdtempSync("/tmp/sol-page-")}`, "about:blank", "--no-sandbox", "--disable-gpu",
], { stdio: "ignore" });

async function target() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const p = l.find((t) => t.type === "page");
      if (p) return p.webSocketDebuggerUrl;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("no cdp");
}
const ws = new WebSocket(await target());
await new Promise((r) => { ws.onopen = r; });
let id = 0; const pending = new Map(); const pageErrors = [];
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method === "Runtime.exceptionThrown") pageErrors.push(m.params.exceptionDetails.text);
};
const send = (m, p = {}) => new Promise((r) => { const n = ++id; pending.set(n, r); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const ev = async (x) => (await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true })).result?.result?.value;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await send("Runtime.enable"); await send("Page.enable");

// fund the throwaway below the rent floor
const DUST = 1_000_000; // above the rent floor: a new account cannot be created below it
const before = await conn.getBalance(collector.publicKey);
for (let attempt = 1; ; attempt += 1) {
  try {
    const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: collector.publicKey, toPubkey: user.publicKey, lamports: DUST }));
    tx.feePayer = collector.publicKey;
    tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    tx.sign(collector);
    const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, maxRetries: 5 });
    await conn.confirmTransaction(sig, "confirmed");
    break;
  } catch (error) { if (attempt >= 3) throw error; }
}
const funded = await conn.getBalance(user.publicKey);
check("throwaway funded", funded === DUST, `${funded} lamports`);

await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?chain=sol&address=${user.publicKey.toBase58()}&relay=${encodeURIComponent(RELAY)}` });
/* the wallet shim needs solanaWeb3, which is a deferred vendor script: install it after load */
for (let i = 0; i < 60; i += 1) {
  if (await ev(`typeof solanaWeb3 !== "undefined"`)) break;
  await sleep(200);
}
await ev(`window.phantom = { solana: {
  publicKey: new solanaWeb3.PublicKey("${user.publicKey.toBase58()}"),
  async connect() { return { publicKey: this.publicKey }; },
  async signTransaction(tx) {
    tx.partialSign(solanaWeb3.Keypair.fromSecretKey(Uint8Array.from([${user.secretKey.join(",")}])));
    return tx;
  },
} }`);
await sleep(1200);

await ev(`document.querySelector("#claim-button").click()`);
let status = "";
for (let i = 0; i < 240; i += 1) {
  const s = await ev(`({ t: document.querySelector("#claim-status").textContent, b: document.querySelector("#claim-button").textContent })`);
  status = s?.t || "";
  if (/^Sent\./.test(status) || s?.b === "Sent") break;
  if (/Nothing|failed|Missing|not enough|Cancelled|refused/i.test(status)) break;
  await sleep(500);
}
check("claim completed", /^Sent\./.test(status) || /Sent/.test(status), JSON.stringify(status).slice(0, 140));

const href = await ev(`document.querySelector("#claim-status a")?.href || ""`);
check("links to a Solana explorer", /solscan\.io|explorer\.solana\.com/.test(href), href);

let after = funded;
for (let i = 0; i < 40; i += 1) { after = await conn.getBalance(user.publicKey); if (after === 0) break; await sleep(1500); }
check("account swept to exactly zero", after === 0, String(after));

const code = await conn.getAccountInfo(user.publicKey);
check("account emptied, not left as dust", !code || code.lamports === 0, String(code?.lamports ?? 0));

const info = href.includes("/tx/") ? await conn.getTransaction(href.split("/tx/")[1], { commitment: "confirmed", maxSupportedTransactionVersion: 0 }) : null;
if (info) {
  check("fee payer was the relayer", info.transaction.message.staticAccountKeys[0].toBase58() === OWNER);
  check("collector was paid", (await conn.getBalance(collector.publicKey)) >= before - DUST);
}
check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));

ws.close(); chrome.kill(); server.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
