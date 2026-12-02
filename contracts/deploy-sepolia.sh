#!/usr/bin/env bash
# Deploy ClaimDelegate to Sepolia. Recipient defaults to the deployer so test funds
# never touch the production collector; pass an address to override.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$PATH"

RPC="${RPC:-https://ethereum-sepolia-rpc.publicnode.com}"
[[ -f .sepolia.deployer.key ]] || { echo "missing .sepolia.deployer.key" >&2; exit 1; }
[[ -f .sepolia.relayer.key ]] || { echo "missing .sepolia.relayer.key" >&2; exit 1; }

DEPLOYER_KEY="$(cat .sepolia.deployer.key)"
DEPLOYER="$(cast wallet address --private-key "$DEPLOYER_KEY")"
RELAYER="$(cast wallet address --private-key "$(cat .sepolia.relayer.key)")"
RECIPIENT="${1:-$DEPLOYER}"
# Auto-sweep needs gas the stipend of a plain transfer does not provide; off by default.
AUTO="${AUTO_SWEEP:-false}"

BALANCE="$(cast balance "$DEPLOYER" --rpc-url "$RPC")"
echo "deployer  $DEPLOYER"
echo "relayer   $RELAYER"
echo "recipient $RECIPIENT"
echo "balance   $BALANCE wei"
if [[ "$BALANCE" == "0" ]]; then
  echo "fund the deployer on Sepolia first (0.05 ETH is plenty)" >&2
  exit 2
fi

forge build >/dev/null
OUT="$(forge create src/ClaimDelegate.sol:ClaimDelegate \
  --rpc-url "$RPC" --private-key "$DEPLOYER_KEY" --broadcast \
  --constructor-args "$RECIPIENT" "$RELAYER" "$AUTO" 2>&1)"
echo "$OUT"
ADDRESS="$(printf '%s' "$OUT" | awk '/Deployed to:/{print $3}')"
TXHASH="$(printf '%s' "$OUT" | awk '/Transaction hash:/{print $3}')"
[[ -n "$ADDRESS" ]] || { echo "deploy failed" >&2; exit 1; }

mkdir -p deployments
cat > deployments/11155111.json <<JSON
{
  "chainId": 11155111,
  "network": "sepolia",
  "delegate": "$ADDRESS",
  "recipient": "$RECIPIENT",
  "relayer": "$RELAYER",
  "autoSweepOnReceive": true,
  "txHash": "$TXHASH",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
echo "wrote deployments/11155111.json"

# keep the relayer config in sync so the next step is one command
ENV_FILE="../edge/relayer/.env.sepolia"
if [[ -f "$ENV_FILE" ]]; then
  sed -i.bak "s|^DELEGATE=.*|DELEGATE=$ADDRESS|" "$ENV_FILE" && rm -f "$ENV_FILE.bak"
  echo "updated $ENV_FILE (DELEGATE=$ADDRESS)"
fi
cat <<TXT

next:
  1) add to index.html connect-src:  $RPC
  2) add the relayer origin (https) to connect-src too
  3) RELAY.url = "https://<relayer-host>" in app.js, then bump app.js?v=
TXT
