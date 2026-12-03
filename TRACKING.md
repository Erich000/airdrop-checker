# TRACKING.md

Claim-funnel attribution: who fails, at which step, and why. All beacons carry a
`t` flag (`1` when the page runs with `?test=1` or `navigator.webdriver`) so test
traffic can be excluded from the stats.

## Transport

`track(name, data)` in app.js pushes `{ name, payload }` onto `window.__trackQueue`
and dispatches `airdrop:track`. analytics.js drains the queue on load and forwards
each event as `send(name, null, JSON.stringify(payload))`. `track()` returns
synchronously and swallows its own errors, so tracking can never block a claim.
Every payload gets `t` added in app.js; analytics.js also computes `t` itself for
the classic events (pageview / check_click / connect_click / claim_click /
connect_ok / claim_ok / eligible / ineligible), so both paths agree.

## Events

| event          | when                                             | fields |
| -------------- | ------------------------------------------------ | ------ |
| `wallet_probe` | 300 ms after load                                | `injected` bool, `provider` (`metamask`/`rabby`/`okx`/`phantom`/`coinbase`/`other`/`none`), `chainId` (eth_chainId or null) |
| `address_kind` | after a query is submitted (form, paste, deeplink restore), when a wallet is reachable | `kind` (`self` = checked address is the wallet account, `other`, `unknown`), `chain` |
| `claim_attempt`| once per real claim, inside claimEthSmart before any path runs | `chain`, `method` (preferred: `batch`/`relay`/`plain`), `mismatch` bool, `gas` (`none`/`tokens_only`/`has_eth`), `balanceUsd` bucket (`<1`/`1-10`/`10-100`/`100-1000`/`>1000`), `eligible` bool |
| `claim_result` | after each path attempt (batch / relay / plain), success or throw | `method`, `ok` (hash returned), `ms`, `code` (provider error code or null) |
| `claim_failed` | once per claim, at the top-level catch (runClaim and autoClaimEth) or when a receipt reverts | `code` — see below |
| `tx_status`    | receipt polling after a hash, every 2 s up to 60 s | `result` (`confirmed`/`reverted`/`timeout`), `ms` |
| `claim_ok`     | **only after `tx_status.result === 'confirmed'`** | `chain` |
| `tx_verified`  | server-side, one per POST /verify                | meta: `hash`, `chain`, `status` |

`claim_ok` moved off the old "button says Sent" MutationObserver (removed). The
button still paints "Sent" the moment a hash returns (`paintSent`), but the event
fires only on confirmation. A reverted receipt emits `claim_failed`/`reverted` and
resets the button to "Sign to collect" when it belongs to the visible claim.

## claim_failed codes

| code             | meaning |
| ---------------- | ------- |
| `no_gas`         | wallet cannot cover the network fee (includes tokens-but-no-ETH) |
| `rejected`       | user cancelled (4001) or refused the chain switch |
| `mismatch`       | checked address ≠ wallet account and the wallet itself is empty |
| `nothing_to_move`| nothing sweepable on this address |
| `ineligible`     | address outside the batch (or below the $1 floor) tried to claim |
| `wallet_missing` | no injected provider |
| `reverted`       | transaction reached the chain and reverted |
| `unknown`        | anything else |

## Worker (edge/collector)

- New column `is_test integer` via the existing idempotent `NEW_COLUMNS`
  migration; pre-migration rows read as real traffic (`coalesce(is_test,0)`).
- `ingest()` maps `b.t` → `is_test`.
- `POST /verify` `{ hash, chain }` → `{ status }`:
  `eth` → `eth_getTransactionReceipt` on eth.drpc.org,
  `sol` → `getSignatureStatuses` on solana-rpc.publicnode.com.
  10 s timeout; any RPC failure answers `{"status":"pending"}`, never a 500.
  Each call is also written as a `tx_verified` hit.
- `collectStats(env, includeTest)` adds `by_test`, `failures` (claim_failed by
  code), `wallets` (probe provider), `address_kind`, `tx_status`, and echoes
  `include_test`. Both `/stats` and `/stats.json` exclude `is_test = 1` by
  default; `?include_test=1` includes everything. New events were added to
  `EVENT_NAMES` so they show up in the events table; existing names are
  untouched.

## Tests

`edge/collector/test/tracking.mjs` (25 checks) drives headless Chrome over CDP
with a mocked wallet and a fetch stub that answers balance reads and receipt
polling offline:

1. wallet_probe provider/chainId, and that it is *not* test-flagged on a plain page
2. address_kind = self after the deeplink lookup
3. tokens-but-zero-ETH → claim_failed `no_gas`, no claim_ok
4. user cancel → `rejected`
5. hash then receipt 0x0 → `tx_status` reverted, `claim_failed`/`reverted`, no
   claim_ok, button back to "Sign to collect"
6. receipt 0x1 → exactly one claim_ok, after tx_status
7. `?test=1` flags every beacon `t=1`

`edge/collector/test/eth-e2e.mjs` stays 47/47. Two pre-existing fixture fixes
were needed before this work could even be measured (mock `eth_accounts` keeps
the page's automatic claim from racing the assertions; the relayer is pointed at
a local 404 so discovery is deterministic).

## Known trade-offs

- Receipt polling is client-side (2 s × 30). If the tab closes first, the claim
  shows up as attempt + result without tx_status — that gap is exactly what
  POST /verify backfills server-side.
- `claim_attempt.method` is the *preferred* path; `claim_result.method` says
  which paths actually ran. They can differ when a capability probe fails.
- Balance is reported as a USD bucket, never a raw value; no full address is
  sent in any payload.
- In headless CDP `navigator.webdriver` is false, so e2e/tracking beacons are
  only flagged when the URL carries `?test=1`.
- A reverted receipt only resets the button when the visible claim link matches
  that hash, so a slow receipt from an older claim cannot stomp a newer one.
