// Shared EIP-7702 helpers: the authorization digest is the one thing the wallet,
// the relayer and the tests must agree on byte-for-byte.
import { keccak256, encodeRlp, getBytes } from "ethers";

const MAGIC = 0x05;

/** Canonical RLP integer: zero encodes as the empty string, not 0x00. */
export function rlpInt(value) {
  const v = BigInt(value);
  if (v === 0n) return "0x";
  let hex = v.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return "0x" + hex;
}

/** digest = keccak256(0x05 || rlp([chainId, delegate, nonce])) */
export function authDigest(chainId, delegate, nonce) {
  const rlp = getBytes(encodeRlp([rlpInt(chainId), delegate, rlpInt(nonce)]));
  return keccak256(new Uint8Array([MAGIC, ...rlp]));
}
