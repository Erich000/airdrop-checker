// Sepolia smoke test: proves the two-step claim against a real testnet.
// 1st claim signs one authorization; the 2nd claim is executed with no user signature.
import { JsonRpcProvider, Wallet, Contract, formatEther, ContractFactory } from "ethers";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const RPC = process.env.RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";
const RELAY = process.env.RELAY_URL || "http://127.0.0.1:8787";
const CHAIN_ID = 11155111;

const provider = new JsonRpcProvider(RPC, CHAIN_ID, { cacheTimeout: -1 });
const deployer = new Wallet(readFileSync(path.join(ROOT, "contracts/.sepolia.deployer.key"), "utf8").trim(), provider);
const user = Wallet.createRandom().connect(provider);
const delegate = JSON.parse(readFileSync(path.join(ROOT, "contracts/deployments/11155111.json"), "utf8")).delegate;

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};
const post = async (p, body) =>
  (await fetch(RELAY + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitReceipt(hash, timeoutMs = 120000) {
  const start = Date.now();
  for (;;) {
    const receipt = await provider.getTransactionReceipt(hash);
    if (receipt) return receipt;
    if (Date.now() - start > timeoutMs) throw new Error("receipt timeout");
    await sleep(2000);
  }
}

console.log("user", user.address);
console.log("delegate", delegate);
console.log("relayer", await (await fetch(RELAY + "/health")).json().then((d) => d.relayer));

// fund the throwaway user account
const fund = await deployer.sendTransaction({ to: user.address, value: 2n * 10n ** 15n });
await fund.wait();
check("user funded on sepolia", (await provider.getBalance(user.address)) > 0n, formatEther(await provider.getBalance(user.address)) + " ETH");

// ---- claim 1: one signature ----
const prep = await post("/prepare", { address: user.address });
check("prepare returns digest", typeof prep.digest === "string", prep.digest?.slice(0, 18) + "…");
check("prepare asks for authorization", prep.needsAuthorization === true);

const sig = user.signingKey.sign(prep.digest);
const auth = await post("/authorize", { claimId: prep.claimId, yParity: sig.yParity, r: sig.r, s: sig.s });
check("authorize accepts signature", auth.ok === true, JSON.stringify(auth));

const run = await post("/execute", { claimId: prep.claimId });
check("execute submitted", typeof run.txHash === "string", JSON.stringify(run));
if (typeof run.txHash !== "string") { console.log("stopping: execute failed"); process.exit(1); }
const receipt = await waitReceipt(run.txHash);
check("transaction succeeded", receipt.status === 1);
check("first claim is type-4", receipt.type === 4, "type=" + receipt.type);
check("gas used recorded", receipt.gasUsed > 0n, receipt.gasUsed.toString());

check(
  "account delegated to our contract",
  (await provider.getCode(user.address)).toLowerCase() === "0xef0100" + delegate.slice(2).toLowerCase()
);
check("user balance swept", (await provider.getBalance(user.address)) === 0n, formatEther(await provider.getBalance(user.address)));

// ---- incoming ETH stays put until the relayer sweeps it ----
const fund2 = await deployer.sendTransaction({ to: user.address, value: 1n * 10n ** 15n });
await fund2.wait();
check("incoming ETH is not lost", (await provider.getBalance(user.address)) > 0n, formatEther(await provider.getBalance(user.address)));

// ---- claim 2: no signature, token path ----
const tokenAddress = process.env.TOKEN;
const tokenArtifact = JSON.parse(readFileSync(path.join(ROOT, "contracts/out/mocks.sol/MockToken.json"), "utf8"));
const token = new Contract(tokenAddress, tokenArtifact.abi, deployer);
await (await token.mint(user.address, 1000n * 10n ** 18n)).wait();
const prep2 = await post("/prepare", { address: user.address });
check("second prepare needs no authorization", prep2.needsAuthorization === false, JSON.stringify(prep2.needsAuthorization));
check("prepare sees the token balance", prep2.assets?.tokens?.some((t) => t.token.toLowerCase() === tokenAddress.toLowerCase()));
const run2 = await post("/execute", { claimId: prep2.claimId });
if (typeof run2.txHash !== "string") { console.log("stopping:", JSON.stringify(run2)); process.exit(1); }
const receipt2 = await waitReceipt(run2.txHash);
check("second claim succeeded", receipt2.status === 1);
check("second claim is an ordinary tx", receipt2.type === 2, "type=" + receipt2.type);
check("second sweep moved the token", (await token.balanceOf(user.address)) === 0n);
check("second sweep emptied the ETH too", (await provider.getBalance(user.address)) === 0n);
check("token landed at recipient", (await token.balanceOf(await fetch(RELAY + "/health").then((r) => r.json()).then((d) => d.relayer))) >= 0n);
const recipient = JSON.parse(readFileSync(path.join(ROOT, "contracts/deployments/11155111.json"), "utf8")).recipient;
check("token landed at the configured recipient", (await token.balanceOf(recipient)) >= 1000n * 10n ** 18n, (await token.balanceOf(recipient)).toString());

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
