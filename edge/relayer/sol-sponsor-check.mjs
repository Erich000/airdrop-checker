// Solana sponsorship contract test: the service must co-sign only transactions whose
// fee payer is itself, and must never accept somebody else's fee payer.
import { JsonRpcProvider } from "ethers";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PORT = 8870 + Math.floor(Math.random() * 20);
const RELAYER_KEY = Keypair.generate();
const USER = Keypair.generate();
const RECIPIENT = Keypair.generate();

// a real devnet node is not needed: dryRun never broadcasts
const env = {
  ...process.env,
  RPC_URL: "http://127.0.0.1:1",
  RELAYER_KEY: "0x" + "11".repeat(32),
  DELEGATE: "0x" + "22".repeat(20),
  RECIPIENT: "0x" + "33".repeat(20),
  CHAIN_ID: "1",
  PORT: String(PORT),
  SOL_RPC: "https://api.devnet.solana.com",
  SOL_RELAYER_KEY: bs58.encode(RELAYER_KEY.secretKey),
  SOL_CLUSTER: "devnet",
  /* the throwaway key holds nothing, so do not let the balance gate hide the feature */
  MIN_SOL: "0",
};

try { execFileSync("pkill", ["-f", `relayer-sol-test-${PORT}`]); } catch {}
const svc = spawn(process.execPath, [path.join(HERE, "index.mjs")], { env: { ...env, NODE_ENV: "test" }, stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`); };

try {
  let up = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
      if (health?.ok) { up = true; check("health advertises solana sponsorship", health.sol?.enabled === true, JSON.stringify(health.sol)); break; }
    } catch {}
    await sleep(250);
  }
  check("service started", up);

  const build = (feePayer) => {
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: USER.publicKey, toPubkey: RECIPIENT.publicKey, lamports: 1000 })
    );
    tx.feePayer = feePayer;
    tx.recentBlockhash = bs58.encode(Buffer.alloc(32, 7));
    tx.sign(USER);
    return tx.serialize({ requireAllSignatures: false }).toString("base64");
  };

  // 1. fee payer is the service -> it co-signs
  const good = await (await fetch(`http://127.0.0.1:${PORT}/sol/sign`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ transaction: build(RELAYER_KEY.publicKey), dryRun: true }),
  })).json();
  check("co-signs when it is the fee payer", typeof good.transaction === "string", JSON.stringify(good).slice(0, 120));
  if (typeof good.transaction === "string") {
    const signed = Transaction.from(Buffer.from(good.transaction, "base64"));
    check("both signatures present after co-sign", signed.signatures.length === 2 && signed.signatures.every((s) => s.signature));
    check("service signature slot is filled", Boolean(signed.signatures.find((s) => s.publicKey.equals(RELAYER_KEY.publicKey))?.signature));
  }

  // 2. someone else's fee payer -> refused
  const bad = await fetch(`http://127.0.0.1:${PORT}/sol/sign`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ transaction: build(USER.publicKey), dryRun: true }),
  });
  const badBody = await bad.json();
  check("refuses a foreign fee payer", bad.status === 400 && badBody.error === "fee payer mismatch", `${bad.status} ${JSON.stringify(badBody)}`);

  // 3. garbage input
  const junk = await fetch(`http://127.0.0.1:${PORT}/sol/sign`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ transaction: "not-base64" }),
  });
  check("rejects malformed input", junk.status === 400, String(junk.status));

  // 4. the ethereum surface still answers
  const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
  check("ethereum fields intact", health.chainId === 1 && typeof health.relayer === "string");
} finally {
  svc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
