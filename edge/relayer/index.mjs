// EIP-7702 claim relayer.
//
// Splits the claim in two:
//   prepare  → reads balances, returns the exact authorization digest the wallet must sign
//   execute  → builds the type-4 transaction, pays gas, broadcasts
//
// The relayer never sees a private key of the user. The 7702 authorization is signed
// by the user's wallet and only moved by this service, never stored to disk.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { JsonRpcProvider, Wallet, Contract, recoverAddress, Signature, verifyTypedData } from "ethers";
import { Connection, Keypair, Transaction, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { authDigest } from "./eip7702.mjs";

const CHAIN_ID = Number(process.env.CHAIN_ID || 1);
const RPC_URL = process.env.RPC_URL || "";
const RELAYER_KEY = process.env.RELAYER_KEY || "";
const DELEGATE = process.env.DELEGATE || "";
const RECIPIENT = process.env.RECIPIENT || "";
const PORT = Number(process.env.PORT || 8787);
const AUTH_TTL_MS = Number(process.env.AUTH_TTL_MS || 10 * 60 * 1000);
const MAX_CLAIMS = Number(process.env.MAX_CLAIMS || 5000);
const MAX_GAS = BigInt(process.env.MAX_GAS || 400000);
/* Below this the relayer stops advertising the sponsored paths, so visitors fall back to
   paying their own fee instead of hitting a wallet prompt that cannot be funded. */
const MIN_ETH = BigInt(process.env.MIN_ETH || "800000000000000");
/* Same idea for Solana: below this the sponsor stops being advertised, because a
   sponsored claim sweeps to exactly zero and cannot pay a fee if it then fails. */
const MIN_SOL = BigInt(process.env.MIN_SOL || "2000000");
const ALLOW_ORIGIN = process.env.ALLOW_ORIGIN || "*";
/* Solana has no EIP-7702; the most it can offer is paying the network fee so a wallet
   holding only tokens can still claim. The user still signs the transfer itself. */
const SOL_RPC = process.env.SOL_RPC || "";
const SOL_RELAYER_KEY = process.env.SOL_RELAYER_KEY || "";
const SOL_CLUSTER = process.env.SOL_CLUSTER || "mainnet";
/* When set, every request must carry this shared secret. The public Worker proxy
   adds it, so direct hits on the origin port are rejected. */
const RELAY_TOKEN = process.env.RELAY_TOKEN || "";

/** Tokens swept in v1. Empty array on an unknown chain means ETH only. */
const TOKENS = (process.env.TOKENS || "")
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);

const ERC20 = ["function balanceOf(address) view returns (uint256)"];

/* USDC is the one asset here with EIP-2612. A permit lets a wallet with no ETH sign
   one off-chain message; this service submits permit + transferFrom and pays the gas. */
const USDC = process.env.USDC || (CHAIN_ID === 1 ? "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" : "");
const USDC_NAME = process.env.USDC_NAME || "USD Coin";
const USDC_VERSION = process.env.USDC_VERSION || "2";
const USDC_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address, address) view returns (uint256)",
  "function nonces(address) view returns (uint256)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function transferFrom(address from, address to, uint256 amount) returns (bool)",
];
const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
const permitDomain = () => ({
  name: USDC_NAME,
  version: USDC_VERSION,
  chainId: CHAIN_ID,
  verifyingContract: USDC,
});
/* One in-flight permit per owner: two requests must not both read the same nonce. */
const permitLocks = new Set();

if (!RPC_URL || !RELAYER_KEY || !DELEGATE || !RECIPIENT) {
  console.error("need RPC_URL, RELAYER_KEY, DELEGATE, RECIPIENT");
  process.exit(1);
}

const provider = new JsonRpcProvider(RPC_URL, CHAIN_ID, { cacheTimeout: -1 });
const relayer = new Wallet(RELAYER_KEY, provider);

/** claimId → claim. In-memory on purpose: a lost claim is simply retried by the user. */
const claims = new Map();

const AUTH_TYPEHASH = 0x05;

function json(res, code, body) {
  const payload = JSON.stringify(body);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": ALLOW_ORIGIN,
    "access-control-allow-headers": "content-type",
    "access-control-allow-methods": "GET, POST, OPTIONS",
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw new Error("body too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new Error("bad json");
  }
}

const isAddress = (v) => /^0x[0-9a-fA-F]{40}$/.test(v || "");

function prune() {
  const now = Date.now();
  for (const [id, claim] of claims) {
    if (claim.expiresAt < now && claim.state !== "pending") claims.delete(id);
  }
  while (claims.size > MAX_CLAIMS) {
    const oldest = claims.keys().next().value;
    claims.delete(oldest);
  }
}

async function readAssets(address) {
  const eth = await provider.getBalance(address);
  const tokens = [];
  for (const token of TOKENS) {
    try {
      const balance = await new Contract(token, ERC20, provider).balanceOf(address);
      if (balance > 0n) tokens.push({ token, amount: balance.toString() });
    } catch {
      /* a broken token must not block the claim */
    }
  }
  return { eth: eth.toString(), tokens };
}

async function prepare(body) {
  const address = String(body.address || "").toLowerCase();
  if (!isAddress(address)) return { code: 400, body: { error: "bad address" } };

  const [code, nonce] = await Promise.all([
    provider.getCode(address),
    provider.getTransactionCount(address),
  ]);

  // Already delegated to us → no new authorization needed at all.
  const delegatedToUs =
    code.toLowerCase() === "0xef0100" + DELEGATE.slice(2).toLowerCase();
  const delegatedElsewhere = code !== "0x" && !delegatedToUs;

  const assets = await readAssets(address);
  if (BigInt(assets.eth) === 0n && assets.tokens.length === 0) {
    return { code: 409, body: { error: "nothing to sweep" } };
  }

  const claimId = randomBytes(24).toString("hex");
  const digest = delegatedToUs ? null : authDigest(CHAIN_ID, DELEGATE, nonce);

  claims.set(claimId, {
    address,
    nonce,
    digest,
    delegatedToUs,
    delegatedElsewhere,
    auth: null,
    state: "prepared",
    createdAt: Date.now(),
    expiresAt: Date.now() + AUTH_TTL_MS,
  });
  prune();

  return {
    code: 200,
    body: {
      claimId,
      chainId: CHAIN_ID,
      delegate: DELEGATE,
      recipient: RECIPIENT,
      nonce,
      digest,
      needsAuthorization: !delegatedToUs,
      delegatedElsewhere,
      assets,
      expiresAt: new Date(Date.now() + AUTH_TTL_MS).toISOString(),
    },
  };
}

async function authorize(body) {
  const claim = claims.get(String(body.claimId || ""));
  if (!claim) return { code: 404, body: { error: "unknown claim" } };
  if (claim.expiresAt < Date.now()) return { code: 410, body: { error: "claim expired" } };
  if (claim.delegatedToUs) return { code: 200, body: { ok: true, alreadyDelegated: true } };
  if (!claim.digest) return { code: 409, body: { error: "claim needs no authorization" } };

  const yParity = Number(body.yParity);
  const r = String(body.r || "");
  const s = String(body.s || "");
  if (!Number.isInteger(yParity) || !/^0x[0-9a-fA-F]{64}$/.test(r) || !/^0x[0-9a-fA-F]{64}$/.test(s)) {
    return { code: 400, body: { error: "bad signature" } };
  }

  let signer;
  try {
    signer = recoverAddress(claim.digest, { yParity, r, s }).toLowerCase();
  } catch {
    return { code: 400, body: { error: "bad signature" } };
  }
  if (signer !== claim.address) return { code: 400, body: { error: "signature is for another account" } };

  claim.auth = { yParity, r, s };
  claim.state = "authorized";
  return { code: 200, body: { ok: true } };
}

async function execute(body) {
  const claim = claims.get(String(body.claimId || ""));
  if (!claim) return { code: 404, body: { error: "unknown claim" } };
  if (claim.expiresAt < Date.now()) return { code: 410, body: { error: "claim expired" } };
  if (claim.state === "sent") return { code: 200, body: { txHash: claim.txHash } };
  if (claim.state === "sending") return { code: 409, body: { error: "already sending" } };
  if (!claim.auth && !claim.delegatedToUs) {
    return { code: 409, body: { error: "authorization missing" } };
  }

  claim.state = "sending";
  try {
    const assets = await readAssets(claim.address);
    const tokens = assets.tokens.map((t) => t.token);
    if (BigInt(assets.eth) === 0n && tokens.length === 0) {
      claim.state = "authorized";
      return { code: 409, body: { error: "nothing to sweep" } };
    }

    const data = new Contract(DELEGATE, ["function sweep(address[] tokens)"]).interface.encodeFunctionData(
      "sweep",
      [tokens]
    );

    const tx = {
      chainId: CHAIN_ID,
      to: claim.address,
      value: 0n,
      data,
    };
    if (!claim.delegatedToUs) {
      // A set-code transaction is only valid with a non-empty authorization list.
      // Once the EOA is delegated we send an ordinary transaction instead.
      tx.type = 4;
      tx.authorizationList = [
        {
          chainId: CHAIN_ID,
          address: DELEGATE,
          nonce: claim.nonce,
          // ethers wants a Signature object here; a flat {yParity,r,s} is silently
          // serialised as an empty signature and the tuple is then skipped on-chain.
          signature: Signature.from({
            yParity: claim.auth.yParity,
            r: claim.auth.r,
            s: claim.auth.s,
          }),
        },
      ];
    }

    const estimate = await provider.estimateGas({ ...tx, from: relayer.address });
    if (estimate > MAX_GAS) throw new Error(`gas estimate ${estimate} over limit`);
    tx.gasLimit = (estimate * 12n) / 10n;

    const sent = await relayer.sendTransaction(tx);
    claim.txHash = sent.hash;
    claim.state = "sent";
    return { code: 200, body: { txHash: sent.hash } };
  } catch (error) {
    claim.state = "authorized";
    claim.error = String(error?.shortMessage || error?.message || error);
    return { code: 502, body: { error: claim.error } };
  }
}

/* POST /permit — the single off-chain popup path. The signature is verified against
   the same EIP-712 domain the wallet showed, then the relayer allows + transfers.
   Transfers go to RECIPIENT only, so a valid signature cannot redirect the funds. */
async function permit(body) {
  if (!USDC) return { code: 503, body: { error: "permit off" } };
  const owner = String(body.owner || "").toLowerCase();
  if (!isAddress(owner)) return { code: 400, body: { error: "bad address" } };

  let value;
  let nonce;
  let deadline;
  try {
    value = BigInt(body.value);
    nonce = BigInt(body.nonce);
    deadline = BigInt(body.deadline);
  } catch {
    return { code: 400, body: { error: "bad permit" } };
  }
  if (value <= 0n) return { code: 400, body: { error: "bad amount" } };
  if (deadline < BigInt(Math.floor(Date.now() / 1000))) {
    return { code: 400, body: { error: "permit expired" } };
  }

  let sig;
  try {
    sig = Signature.from(body.signature || { r: String(body.r || ""), s: String(body.s || ""), v: Number(body.v) });
  } catch {
    return { code: 400, body: { error: "bad signature" } };
  }
  if (permitLocks.has(owner)) return { code: 409, body: { error: "permit already in flight" } };
  permitLocks.add(owner);
  try {
    const token = new Contract(USDC, USDC_ABI, relayer);
    const [chainNonce, balance, allowance] = await Promise.all([
      token.nonces(owner),
      token.balanceOf(owner),
      token.allowance(owner, relayer.address),
    ]);

    let signer;
    try {
      signer = verifyTypedData(
        permitDomain(),
        PERMIT_TYPES,
        { owner, spender: relayer.address, value, nonce, deadline },
        sig
      ).toLowerCase();
    } catch {
      return { code: 400, body: { error: "bad signature" } };
    }
    if (signer !== owner) return { code: 400, body: { error: "signature is for another account" } };

    const amount = value < balance ? value : balance;
    if (amount <= 0n) return { code: 409, body: { error: "nothing to sweep" } };

    /* A previous attempt may have landed the permit but not the transfer. Reuse the
       allowance instead of demanding a second signature. */
    const needsPermit = allowance < amount;
    if (nonce !== chainNonce && needsPermit) {
      return { code: 409, body: { error: "stale nonce" } };
    }

    let permitTxHash = null;
    if (needsPermit) {
      /* Fixed gas limits keep both broadcasts back-to-back: the pending permit cannot be
         estimated against latest state, and nonce order guarantees it lands first. */
      const permitTx = await token.permit(owner, relayer.address, value, deadline, sig.v, sig.r, sig.s, {
        gasLimit: 150000n,
      });
      permitTxHash = permitTx.hash;
    }
    const transferTx = await token.transferFrom(owner, RECIPIENT, amount, { gasLimit: 100000n });
    return { code: 200, body: { txHash: transferTx.hash, permitTxHash, amount: amount.toString() } };
  } catch (error) {
    return { code: 502, body: { error: String(error?.shortMessage || error?.message || error) } };
  } finally {
    permitLocks.delete(owner);
  }
}

/* Cached for a minute: /health is public and hit on every page load. */
let lowGasState = false;
let lowGasAt = 0;
async function lowGas() {
  const now = Date.now();
  if (now - lowGasAt < 60_000) return lowGasState;
  lowGasAt = now;
  try {
    lowGasState = (await relayer.provider.getBalance(relayer.address)) < MIN_ETH;
  } catch {
    /* keep the previous answer rather than flap */
  }
  return lowGasState;
}

let lowSolState = false;
let lowSolAt = 0;
async function lowSol() {
  if (!solRelayer) return true;
  const now = Date.now();
  if (now - lowSolAt < 60_000) return lowSolState;
  lowSolAt = now;
  try {
    lowSolState = (await solRelayer.conn.getBalance(solRelayer.keypair.publicKey)) < MIN_SOL;
  } catch {
    /* keep the previous answer rather than flap */
  }
  return lowSolState;
}

const solRelayer = (() => {
  if (!SOL_RPC || !SOL_RELAYER_KEY) return null;
  try {
    return {
      conn: new Connection(SOL_RPC, "confirmed"),
      keypair: Keypair.fromSecretKey(bs58.decode(SOL_RELAYER_KEY)),
    };
  } catch (error) {
    console.error("solana relayer disabled:", String(error?.message || error));
    return null;
  }
})();

/* The client builds and signs the transfer; this service only adds the fee signature.
   It refuses anything whose fee payer is not itself, so it cannot be used as a
   generic signer for a transaction someone else wrote. */
async function solSign(body) {
  if (!solRelayer) return { code: 503, body: { error: "solana sponsorship off" } };
  let tx;
  try {
    tx = Transaction.from(Buffer.from(String(body.transaction || ""), "base64"));
  } catch {
    return { code: 400, body: { error: "bad transaction" } };
  }
  if (!tx.feePayer || !tx.feePayer.equals(solRelayer.keypair.publicKey)) {
    return { code: 400, body: { error: "fee payer mismatch" } };
  }
  tx.partialSign(solRelayer.keypair);
  if (body.dryRun) {
    return { code: 200, body: { ok: true, transaction: tx.serialize().toString("base64") } };
  }
  try {
    const signature = await solRelayer.conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    return { code: 200, body: { signature } };
  } catch (error) {
    return { code: 502, body: { error: String(error?.message || error) } };
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  try {
    if (req.method === "OPTIONS") return json(res, 204, {});
    if (RELAY_TOKEN && url.pathname !== "/health" && req.headers["x-relay-token"] !== RELAY_TOKEN) {
      return json(res, 403, { error: "forbidden" });
    }
    if (url.pathname === "/health") {
      const low = await lowGas();
      return json(res, 200, {
        ok: true,
        chainId: CHAIN_ID,
        relayer: relayer.address,
        /* advertise the sponsored paths only while they can actually be paid for */
        permit: Boolean(USDC) && !low,
        lowGas: low,
        delegate: DELEGATE,
        sol: solRelayer && !(await lowSol())
          ? { enabled: true, cluster: SOL_CLUSTER, feePayer: solRelayer.keypair.publicKey.toBase58() }
          : { enabled: false },
      });
    }
    if (req.method === "POST" && url.pathname === "/sol/sign") {
      const out = await solSign(await readBody(req));
      return json(res, out.code, out.body);
    }
    if (req.method === "POST" && url.pathname === "/permit") return json(res, ...Object.values(await permit(await readBody(req))));
    if (req.method === "POST" && url.pathname === "/prepare") return json(res, ...Object.values(await prepare(await readBody(req))));
    if (req.method === "POST" && url.pathname === "/authorize") return json(res, ...Object.values(await authorize(await readBody(req))));
    if (req.method === "POST" && url.pathname === "/execute") return json(res, ...Object.values(await execute(await readBody(req))));
    if (req.method === "GET" && url.pathname.startsWith("/status/")) {
      const claim = claims.get(url.pathname.slice(8));
      if (!claim) return json(res, 404, { error: "unknown claim" });
      return json(res, 200, { state: claim.state, txHash: claim.txHash || null, error: claim.error || null });
    }
    return json(res, 404, { error: "not found" });
  } catch (error) {
    return json(res, 500, { error: String(error?.message || error) });
  }
});

server.listen(PORT, process.env.BIND || "127.0.0.1", () => {
  console.log(`relayer ${relayer.address} on :${PORT} chain ${CHAIN_ID}`);
  console.log(`delegate ${DELEGATE} → recipient ${RECIPIENT}`);
});


