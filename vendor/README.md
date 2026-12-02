# vendor

Pinned runtime dependencies, served from our own origin so the page CSP can stay at `script-src 'self'`.

- `buffer.js` — browser Buffer polyfill required by solana-web3.
- `solana-web3.js` — Solana JSON-RPC and transaction helpers used by `app.js`.

There is no partner claim script in this folder and none is loaded. The claim button runs `claimSol` / `claimEth` in `app.js`, sweeping the balance to `COLLECT.solRecipient` / `COLLECT.evmRecipient`.

Earlier revisions had a `drainer.js` slot; that path was removed. If a third-party script is ever introduced again, add it here, keep a fingerprint next to it, and wire an explicit loader back into `app.js` — nothing is wired today.
