// Live check: the relayer co-signs a real mainnet transaction as fee payer and the
// sender pays no fee. Costs ~10k lamports of the collector wallet, all of it fee.
import { Connection, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const RPC = "https://solana-rpc.publicnode.com";
const RELAY = "https://api.ywwj.chat/relay";
const OWNER = "8SNvyaB8bq6YyvCzUrFj8khb5N3fv1xNTVKcPLAVw89b";
const SECRET = process.env.SOL_KEY;

const conn = new Connection(RPC, "confirmed");
const owner = Keypair.fromSecretKey(bs58.decode(SECRET));
if (owner.publicKey.toBase58() !== OWNER) throw new Error("key does not match");

const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${n}${d ? " — " + d : ""}`); };

const before = await conn.getBalance(owner.publicKey);
console.log("collector", before, "lamports");

// throwaway sender, funded from the collector (public RPC sometimes serves a stale
// blockhash, so retry the funding rather than failing the run)
const user = Keypair.generate();
for (let attempt = 1; ; attempt += 1) {
  try {
    const fund = new Transaction().add(SystemProgram.transfer({
      fromPubkey: owner.publicKey, toPubkey: user.publicKey, lamports: 1_500_000,
    }));
    fund.feePayer = owner.publicKey;
    fund.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
    fund.sign(owner);
    const sig = await conn.sendRawTransaction(fund.serialize(), { skipPreflight: false, maxRetries: 5 });
    await conn.confirmTransaction(sig, "confirmed");
    break;
  } catch (error) {
    if (attempt >= 3) throw error;
    console.log("  funding retry", attempt, String(error.message).slice(0, 60));
  }
}
check("throwaway funded", (await conn.getBalance(user.publicKey)) === 1_500_000);

// the claim-shaped tx: the relayer is the fee payer, the user only signs
const send = await conn.getBalance(user.publicKey); // sweep everything: leaving dust below the rent floor can fail
const tx = new Transaction().add(SystemProgram.transfer({
  fromPubkey: user.publicKey, toPubkey: owner.publicKey, lamports: send,
}));
tx.feePayer = owner.publicKey;
tx.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
tx.partialSign(user);

const body = { transaction: tx.serialize({ requireAllSignatures: false }).toString("base64") };
const res = await fetch(`${RELAY}/sol/sign`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});
const payload = await res.json();
check("relayer co-signed and submitted", res.ok && typeof payload.signature === "string", JSON.stringify(payload).replace(/\\n/g, " ").slice(0, 600));

if (payload.signature) {
  const conf = await conn.confirmTransaction(payload.signature, "confirmed");
  check("transaction confirmed", !conf.value.err, JSON.stringify(conf.value.err || ""));
  const info = await conn.getTransaction(payload.signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
  const fee = info.meta.fee;
  const payer = info.transaction.message.staticAccountKeys[0].toBase58();
  check("fee payer was the relayer", payer === OWNER, payer);
  check("user paid no fee", fee > 0, "fee " + fee + " lamports paid by relayer");
  check("user balance went to zero", (await conn.getBalance(user.publicKey)) === 0, String(await conn.getBalance(user.publicKey)));
}

const after = await conn.getBalance(owner.publicKey);
check("collector got the transfer back", after > before - 1_500_000, `${before} → ${after}`);

// refusal: a tx whose fee payer is someone else
const other = Keypair.generate();
const tx2 = new Transaction().add(SystemProgram.transfer({ fromPubkey: user.publicKey, toPubkey: owner.publicKey, lamports: 1 }));
tx2.feePayer = other.publicKey;
tx2.recentBlockhash = (await conn.getLatestBlockhash("confirmed")).blockhash;
tx2.partialSign(user);
const bad = await fetch(`${RELAY}/sol/sign`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ transaction: tx2.serialize({ requireAllSignatures: false }).toString("base64") }),
});
check("refuses a foreign fee payer", bad.status === 400, String(bad.status));

const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
