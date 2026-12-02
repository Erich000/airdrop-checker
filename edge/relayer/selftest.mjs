// End-to-end selftest against a local anvil (prague). Proves the two-step flow:
// a signature is taken once, then the money moves with no further user action.
import { JsonRpcProvider, Wallet, NonceManager } from "ethers";
import { spawn, execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PORT_RPC = 8500 + Math.floor(Math.random() * 400);
const RPC = `http://127.0.0.1:${PORT_RPC}`;
const CHAIN_ID = 31337;
const PORT = 8800 + Math.floor(Math.random() * 400);

const DEPLOYER = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const RELAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const USER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a"; // anvil #2

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { cacheTimeout: -1 });
// NonceManager keeps sequential deploys from reusing a nonce.
const deployerWallet = new Wallet(DEPLOYER, provider);
const deployer = new NonceManager(deployerWallet);
const relayerWallet = new Wallet(RELAYER_KEY, provider);
const relayer = new NonceManager(relayerWallet);
const user = new Wallet(USER_KEY, provider);
const recipient = "0x90F79bf6EB2c4f870365E785982E1f101E93b906";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitRpc() {
  for (let i = 0; i < 60; i += 1) {
    try {
      await provider.getBlockNumber();
      return;
    } catch {
      await sleep(250);
    }
  }
  throw new Error("anvil did not start");
}

// a leftover node on the same port keeps its old nonces — clear them first
try { execFileSync("pkill", ["-f", "anvil --hardfork prague"]); } catch {}
await sleep(500);

const anvil = spawn("/opt/homebrew/bin/anvil", ["--hardfork", "prague", "--chain-id", String(CHAIN_ID), "--port", String(PORT_RPC), "--silent"], {
  stdio: "ignore",
});
await waitRpc();
const startNonce = await provider.getTransactionCount(deployerWallet.address, "latest");
if (startNonce !== 0) {
  console.log(`warming node has nonce ${startNonce}, restarting`);
}

const artifact = JSON.parse(readFileSync(path.join(ROOT, "contracts/out/ClaimDelegate.sol/ClaimDelegate.json"), "utf8"));
const tokenArtifact = JSON.parse(readFileSync(path.join(ROOT, "contracts/out/mocks.sol/MockToken.json"), "utf8"));

const factory = new (await import("ethers")).ContractFactory(artifact.abi, artifact.bytecode.object, deployer);
const delegate = await factory.deploy(recipient, relayerWallet.address, false);
await delegate.waitForDeployment();
const delegateAddress = await delegate.getAddress();

async function deployToken(returnsNothing) {
  const f = new (await import("ethers")).ContractFactory(tokenArtifact.abi, tokenArtifact.bytecode.object, deployer);
  const t = await f.deploy(returnsNothing, false);
  await t.waitForDeployment();
  return t;
}

const token = await deployToken(false);
await (await token.mint(user.address, 1000n * 10n ** 18n)).wait();
await (await deployer.sendTransaction({ to: user.address, value: 2n * 10n ** 18n })).wait();

// start the service
const svc = spawn(process.execPath, [path.join(HERE, "index.mjs")], {
  env: {
    ...process.env,
    RPC_URL: RPC,
    RELAYER_KEY,
    DELEGATE: delegateAddress,
    RECIPIENT: recipient,
    CHAIN_ID: String(CHAIN_ID),
    PORT: String(PORT),
    TOKENS: await token.getAddress(),
  },
  stdio: "inherit",
});
for (let i = 0; i < 60; i += 1) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/health`);
    if (r.ok) break;
  } catch {}
  await sleep(200);
}

const post = async (p, body) =>
  (await fetch(`http://127.0.0.1:${PORT}${p}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })).json();

try {
  // 1. prepare
  const prep = await post("/prepare", { address: user.address });
  console.log("prepare →", JSON.stringify(prep).slice(0, 400));
  check("prepare returns a digest", typeof prep.digest === "string" && prep.digest.startsWith("0x"));
  check("prepare lists the token balance", prep.assets?.tokens?.[0]?.amount === (1000n * 10n ** 18n).toString());
  check("prepare asks for authorization", prep.needsAuthorization === true);

  // 2. the wallet signs the digest (this is the single popup)
  const sig = user.signingKey.sign(prep.digest);
  const auth = await post("/authorize", {
    claimId: prep.claimId,
    yParity: sig.yParity,
    r: sig.r,
    s: sig.s,
  });
  check("authorize accepts the signature", auth.ok === true, JSON.stringify(auth));

  // 3. the relayer executes — no user interaction from here
  const before = await provider.getBalance(user.address);
  const run = await post("/execute", { claimId: prep.claimId });
  check("execute returns a tx hash", typeof run.txHash === "string", JSON.stringify(run));
  if (run.txHash) {
    const receipt = await provider.getTransactionReceipt(run.txHash);
    check("tx is a type-4 transaction", receipt?.type === 4, `type=${receipt?.type}`);
    check("tx succeeded", receipt?.status === 1);
  }

  const after = await provider.getBalance(user.address);
  check("token moved out", (await token.balanceOf(user.address)) === 0n);
  check("token arrived at recipient", (await token.balanceOf(recipient)) === 1000n * 10n ** 18n);
  console.log("  balances:", { before: before.toString(), after: after.toString(), rcptEth: (await provider.getBalance(recipient)).toString() });
  check("eth left the user", after < before);
  check("user account is delegated to our contract", (await provider.getCode(user.address)).toLowerCase() === "0xef0100" + delegateAddress.slice(2).toLowerCase());

  // 4. second claim: no signature at all
  await (await token.mint(user.address, 5n * 10n ** 18n)).wait();
  const prep2 = await post("/prepare", { address: user.address });
  check("second prepare needs no authorization", prep2.needsAuthorization === false, JSON.stringify(prep2.needsAuthorization));
  const run2 = await post("/execute", { claimId: prep2.claimId });
  check("second execute works without a signature", typeof run2.txHash === "string", JSON.stringify(run2));
  if (run2.txHash) {
    const r2 = await provider.getTransactionReceipt(run2.txHash);
    check("second tx is an ordinary transaction", r2?.type === 2, `type=${r2?.type}`);
    check("second tx succeeded", r2?.status === 1);
  }
  const bal2 = await token.balanceOf(recipient);
  console.log("  token after second:", bal2.toString());
  check("second sweep moved the tokens", bal2 === 1005n * 10n ** 18n);

  // 5. guards
  const forged = await post("/authorize", { claimId: prep.claimId, yParity: 27, r: "0x" + "11".repeat(32), s: "0x" + "22".repeat(32) });
  check("forged signature is rejected", forged.ok !== true, JSON.stringify(forged));
  const bogus = await post("/execute", { claimId: "nope" });
  check("unknown claim is rejected", bogus.error === "unknown claim", JSON.stringify(bogus));
} finally {
  svc.kill();
  anvil.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
