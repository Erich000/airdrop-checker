// USDC permit path, end to end.
//
// 1. Relayer: a wallet with USDC and zero ETH signs one EIP-2612 permit. The
//    relayer verifies the domain/signature, submits permit + transferFrom and
//    pays both fees. Replay, wrong spender and expiry are rejected.
// 2. Browser: the real page chooses permit before batch/plain, builds the same
//    EIP-712 payload the wallet shows, never calls eth_sendTransaction, and
//    returns the relayer's transfer hash.
import { spawn, execFileSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ContractFactory, JsonRpcProvider, Wallet, NonceManager, verifyTypedData } from "ethers";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RPC_PORT = 8600 + Math.floor(Math.random() * 300);
const RELAY_PORT = 9100 + Math.floor(Math.random() * 300);
const PAGE_PORT = 9300 + Math.floor(Math.random() * 300);
const CDP_PORT = 9600 + Math.floor(Math.random() * 300);
const RPC = `http://127.0.0.1:${RPC_PORT}`;
const CHAIN_ID = 1;
const DEPLOYER = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const RELAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const RECIPIENT = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png" };

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { cacheTimeout: -1 });
const deployer = new NonceManager(new Wallet(DEPLOYER, provider));
const relayer = new Wallet(RELAYER_KEY, provider);

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const artifactFile = path.join(ROOT, "contracts/out/PermitToken.sol/PermitToken.json");
if (!fs.existsSync(artifactFile)) {
  execFileSync("forge", ["build"], { cwd: path.join(ROOT, "contracts"), stdio: "ignore" });
}
const artifact = JSON.parse(fs.readFileSync(artifactFile, "utf8"));

try { execFileSync("pkill", ["-f", `remote-debugging-port=${CDP_PORT}`]); } catch {}
const anvil = spawn("/opt/homebrew/bin/anvil", ["--hardfork", "prague", "--chain-id", String(CHAIN_ID), "--port", String(RPC_PORT), "--silent"], {
  stdio: "ignore",
});
async function waitRpc() {
  for (let i = 0; i < 80; i += 1) {
    try {
      await provider.getBlockNumber();
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error("anvil did not start");
}
await waitRpc();

const factory = new ContractFactory(artifact.abi, artifact.bytecode.object, deployer);
const token = await factory.deploy();
await token.waitForDeployment();
const tokenAddress = await token.getAddress();

const svc = spawn(process.execPath, [path.join(HERE, "index.mjs")], {
  env: {
    ...process.env,
    RPC_URL: RPC,
    RELAYER_KEY,
    DELEGATE: "0x0000000000000000000000000000000000000001",
    RECIPIENT,
    CHAIN_ID: String(CHAIN_ID),
    PORT: String(RELAY_PORT),
    TOKENS: "",
    USDC: tokenAddress,
  },
  stdio: "inherit",
});

let health;
for (let i = 0; i < 80; i += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${RELAY_PORT}/health`);
    if (response.ok) {
      health = await response.json();
      break;
    }
  } catch {}
  await sleep(200);
}
if (!health) throw new Error("relayer did not start");

const post = async (pathname, body) => {
  const response = await fetch(`http://127.0.0.1:${RELAY_PORT}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

const domain = { name: "USD Coin", version: "2", chainId: CHAIN_ID, verifyingContract: tokenAddress };
const types = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
const permitMessage = (owner, value, nonce, deadline, spender = health.relayer) => ({
  owner,
  spender,
  value,
  nonce,
  deadline,
});
const bodyFor = (message, signature) => ({
  owner: message.owner,
  value: String(message.value),
  nonce: String(message.nonce),
  deadline: String(message.deadline),
  signature,
});

const mint = async (to, amount) => (await token.mint(to, amount)).wait();

let chrome;
let pageServer;
try {
  check("health advertises permit", health.permit === true, JSON.stringify(health.permit));
  check("health advertises a relayer", /^0x[0-9a-fA-F]{40}$/.test(health.relayer || ""), health.relayer);

  // ---- 1. one signature, no user gas
  const user = Wallet.createRandom();
  await mint(user.address, 250n * 10n ** 6n);
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 600);
  const message = permitMessage(user.address, 250n * 10n ** 6n, 0n, deadline);
  const signature = await user.signTypedData(domain, types, message);
  check("signature recovers to the owner", verifyTypedData(domain, types, message, signature).toLowerCase() === user.address.toLowerCase(), verifyTypedData(domain, types, message, signature));
  const userEthBefore = await provider.getBalance(user.address);
  const relayerEthBefore = await provider.getBalance(relayer.address);

  const run = await post("/permit", bodyFor(message, signature));
  console.log("permit →", run.status, JSON.stringify(run.body));
  check("permit accepted", run.status === 200 && /^0x[0-9a-f]{64}$/.test(run.body.txHash || ""), JSON.stringify(run.body));
  if (run.body.txHash) {
    const receipt = await provider.waitForTransaction(run.body.txHash, 1, 15000);
    check("transfer tx succeeded", receipt?.status === 1, `status=${receipt?.status}`);
  }
  check("user usdc swept", (await token.balanceOf(user.address)) === 0n);
  check("recipient received usdc", (await token.balanceOf(RECIPIENT)) === 250n * 10n ** 6n);
  check("user paid no gas", (await provider.getBalance(user.address)) === userEthBefore && userEthBefore === 0n);
  check("relayer paid the gas", (await provider.getBalance(relayer.address)) < relayerEthBefore);
  check("permit nonce advanced", (await token.nonces(user.address)) === 1n);

  // ---- 2. the same signature cannot be replayed
  const replay = await post("/permit", bodyFor(message, signature));
  check("replay rejected", replay.status === 409, `${replay.status} ${JSON.stringify(replay.body)}`);

  // ---- 3. a signature for the wrong spender does not pass
  const other = Wallet.createRandom();
  await mint(other.address, 10n * 10n ** 6n);
  const wrong = permitMessage(other.address, 10n * 10n ** 6n, 0n, BigInt(Math.floor(Date.now() / 1000) + 600), other.address);
  const wrongSig = await other.signTypedData(domain, types, wrong);
  const wrongRun = await post("/permit", bodyFor(wrong, wrongSig));
  check("wrong spender rejected", wrongRun.status === 400, `${wrongRun.status} ${JSON.stringify(wrongRun.body)}`);

  // ---- 4. an expired deadline does not pass
  const stale = Wallet.createRandom();
  await mint(stale.address, 10n * 10n ** 6n);
  const expired = permitMessage(stale.address, 10n * 10n ** 6n, 0n, BigInt(Math.floor(Date.now() / 1000) - 5));
  const expiredSig = await stale.signTypedData(domain, types, expired);
  const expiredRun = await post("/permit", bodyFor(expired, expiredSig));
  check("expired permit rejected", expiredRun.status === 400, `${expiredRun.status} ${JSON.stringify(expiredRun.body)}`);

  // ---- 5. the real page routes permit first and never sends a user transaction
  const browserUser = Wallet.createRandom();
  await mint(browserUser.address, 125n * 10n ** 6n);

  /* The page hardcodes mainnet USDC; point just that constant at the local mock. */
  pageServer = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const file = path.join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end("nope"); }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    /* Production CSP must not carry a localhost origin, so widen it here instead:
       the page is served from 127.0.0.1 and the mock relayer sits on another port. */
    if (url.pathname === "/") {
      const html = fs.readFileSync(file, "utf8").replace("connect-src ", "connect-src http://127.0.0.1:* ");
      res.end(html);
      return;
    }
    if (url.pathname === "/app.js") {
      const code = fs.readFileSync(file, "utf8")
        .replace(
          'const USDC_CONTRACT = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";',
          `const USDC_CONTRACT = "${tokenAddress}";`
        )
        .replace(
          '{ symbol: "USDC", decimals: 6, contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" }',
          `{ symbol: "USDC", decimals: 6, contract: "${tokenAddress}" }`
        );
      res.end(code);
      return;
    }
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => pageServer.listen(PAGE_PORT, r));

  chrome = spawn("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless=new", `--remote-debugging-port=${CDP_PORT}`, "--no-first-run", "--no-default-browser-check",
    `--user-data-dir=${fs.mkdtempSync("/tmp/permit-prof-")}`, "about:blank", "--no-sandbox", "--disable-gpu",
  ], { stdio: "ignore" });

  async function cdp() {
    for (let i = 0; i < 80; i += 1) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        const page = list.find((t) => t.type === "page");
        if (page) return page.webSocketDebuggerUrl;
      } catch {}
      await sleep(250);
    }
    throw new Error("no cdp");
  }
  const ws = new WebSocket(await cdp());
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else if (msg.method === "Runtime.exceptionThrown") console.log("  [page ERR]", msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    else if (msg.method === "Runtime.consoleAPICalled") console.log("  [page]", msg.params.args.map((a) => a.value ?? a.description).join(" "));
  };
  const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  const evalJs = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

  const MOCK = `
window.__calls = [];
window.__tracks = [];
document.addEventListener("airdrop:track", (e) => window.__tracks.push(e.detail));
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const url = String(input?.url || input);
  if (!url.startsWith("https://eth.drpc.org")) return realFetch(input, init);
  const body = JSON.parse(init.body);
  let result = "0x0";
  if (body.method === "eth_call" && String(body.params?.[0]?.to).toLowerCase() === "${tokenAddress.toLowerCase()}") {
    const data = body.params[0].data || "";
    if (data.startsWith("0x70a08231")) result = "0x" + (125000000n).toString(16);
    else if (data.startsWith("0x7ecebe00")) result = "0x0";
  }
  return Promise.resolve(new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }), {
    status: 200, headers: { "content-type": "application/json" },
  }));
};
window.ethereum = {
  isMetaMask: true,
  selectedAddress: "${browserUser.address}",
  async request({ method, params }) {
    window.__calls.push({ method, params });
    if (method === "eth_accounts" || method === "eth_requestAccounts") return ["${browserUser.address}"];
    if (method === "eth_chainId") return "0x1";
    if (method === "wallet_switchEthereumChain") return null;
    if (method === "eth_signTypedData_v4") {
      window.__typed = JSON.parse(params[1]);
      window.__signCalls = (window.__signCalls || 0) + 1;
      return new Promise((resolve) => { window.__resolveSign = resolve; });
    }
    if (method === "wallet_getCapabilities") return { "0x1": { atomic: { status: "ready" } } };
    throw new Error("unmocked " + method);
  },
};
`;
  await send("Page.addScriptToEvaluateOnNewDocument", { source: MOCK });
  await send("Page.navigate", { url: `http://127.0.0.1:${PAGE_PORT}/?chain=eth&relay=http://127.0.0.1:${RELAY_PORT}` });
  await sleep(900);

  const claimCall = send("Runtime.evaluate", {
    expression: `claimEthSmart("${browserUser.address.toLowerCase()}")`,
    awaitPromise: true,
    returnByValue: true,
  });
  let typed;
  for (let i = 0; i < 120; i += 1) {
    typed = await evalJs("window.__typed || null");
    if (typed) break;
    await sleep(250);
  }
  check("page asked for a permit signature", Boolean(typed), typed ? "signed payload present" : "no signature request");
  let pageHash = "";
  if (typed) {
    check("permit owner is the checked address", typed.message?.owner?.toLowerCase() === browserUser.address.toLowerCase(), typed.message?.owner);
    check("permit spender is the relayer", typed.message?.spender?.toLowerCase() === health.relayer.toLowerCase(), typed.message?.spender);
    check("permit value is the whole usdc balance", typed.message?.value === "125000000", typed.message?.value);
    check("permit nonce is current", typed.message?.nonce === "0", typed.message?.nonce);
    check("domain pins usdc and chain 1", typed.domain?.verifyingContract?.toLowerCase() === tokenAddress.toLowerCase() && typed.domain?.chainId === 1 && typed.domain?.name === "USD Coin" && typed.domain?.version === "2", JSON.stringify(typed.domain));
    const window = Math.floor(Date.now() / 1000);
    const typedDeadline = Number(typed.message?.deadline);
    check("deadline is short lived", typedDeadline > window + 1500 && typedDeadline <= window + 1900, String(typedDeadline - window));
    const pageSig = await browserUser.signTypedData(typed.domain, typed.types, typed.message);
    await evalJs(`window.__resolveSign("${pageSig}")`);
    const claimResult = await claimCall;
    pageHash = claimResult?.result?.result?.value || "";
    check("page returns the relayer tx hash", /^0x[0-9a-f]{64}$/.test(pageHash), pageHash);
    if (pageHash) {
      const receipt = await provider.waitForTransaction(pageHash, 1, 15000);
      check("browser transfer succeeded", receipt?.status === 1, `status=${receipt?.status}`);
    }
    check("browser usdc swept", (await token.balanceOf(browserUser.address)) === 0n);
    check("browser user paid no gas", (await provider.getBalance(browserUser.address)) === 0n);
    const methods = (await evalJs("window.__calls.map((c) => c.method)")) || [];
    check("exactly one signature prompt", ((await evalJs("window.__signCalls")) || 0) === 1);
    check("no user transaction was sent", !methods.includes("eth_sendTransaction") && !methods.includes("wallet_sendCalls"), JSON.stringify(methods));
    const attempt = ((await evalJs("window.__tracks")) || []).find((e) => e.name === "claim_attempt");
    check("analytics method is permit", attempt?.payload?.method === "permit", JSON.stringify(attempt?.payload));
  }
  ws.close();
} finally {
  if (chrome) chrome.kill();
  svc.kill();
  anvil.kill();
  if (pageServer) pageServer.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
