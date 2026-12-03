# Relayer — EIP-7702 claim service

Two-step claim: the wallet signs an authorization once, then every claim is executed
by this service without another prompt. The service never sees a user private key.

## Flow

```
POST /prepare    {address}            → claimId, digest, nonce, assets, needsAuthorization
POST /authorize  {claimId,yParity,r,s} → verifies the signature recovers to address
POST /execute    {claimId}             → builds type-4 (first claim) or type-2 (later), pays gas
POST /permit     {owner,value,nonce,deadline,v,r,s}
                                       → verifies the USDC EIP-2612 permit, submits
                                         permit + transferFrom, pays both fees
GET  /status/:id                       → prepared | authorized | sent | failed
```

`/permit` is the no-ETH path: the wallet signs one EIP-712 `Permit(owner,spender,value,nonce,deadline)`
with this relayer as `spender`; the relayer transfers the USDC to the fixed recipient.
It is enabled when `USDC` is configured (defaults to mainnet USDC on `CHAIN_ID=1`).

`/prepare` returns `needsAuthorization: false` when `eth_getCode(address)` is already
`0xef0100 || DELEGATE`, so repeat claims skip the wallet entirely.

## Run

```bash
npm install
# USDC defaults to mainnet USDC when CHAIN_ID=1
RPC_URL=https://eth.drpc.org \
RELAYER_KEY=0x...            # funded relayer key, never commit it
DELEGATE=0x...               # deployed ClaimDelegate
RECIPIENT=0x...              # must equal the contract's immutable recipient
TOKENS=0xdAC17F958D2ee523a2206206994597C13D831ec7,0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 \
CHAIN_ID=1 PORT=8787 node index.mjs
```

`MAX_GAS` (default 400000) caps a single claim; `AUTH_TTL_MS` (default 10 min) expires
unused authorizations. Claims live in memory only — a lost claim is retried by the user.

## Test

```bash
npm run selftest     # anvil + deploy + full two-step flow, 18 assertions
node permit-check.mjs # anvil + local permit token + browser permit flow
```

## Still required before mainnet

- Deploy `contracts/src/ClaimDelegate.sol` with the relayer address as the second ctor arg.
- Fund the relayer with native gas on the target chain.
- Put a TLS-terminating proxy in front of this service and set `ALLOW_ORIGIN` to the site.
- Add the relayer origin to `connect-src` in `index.html`.
- Point `RELAY.url` in `app.js` at it (or keep `?relay=` for testing).
