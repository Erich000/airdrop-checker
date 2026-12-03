#!/usr/bin/env bash
# Deploy ClaimDelegate to Ethereum mainnet. The recipient defaults to the production
# collector wallet; pass an address as $1 to override (e.g. your own for a burn-in run).
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:$PATH"

RPC="${RPC:-https://ethereum-rpc.publicnode.com}"
[[ -f .mainnet.deployer.key ]] || { echo "missing .mainnet.deployer.key" >&2; exit 1; }
[[ -f .mainnet.relayer.key ]] || { echo "missing .mainnet.relayer.key" >&2; exit 1; }

DEPLOYER_KEY="$(cat .mainnet.deployer.key)"
DEPLOYER="$(cast wallet address --private-key "$DEPLOYER_KEY")"
RELAYER="$(cast wallet address --private-key "$(cat .mainnet.relayer.key)")"
RECIPIENT="${1:-0x9FC141c559a8D667FD035D90ee3b961bEf758594}"
# Auto-sweep needs gas the stipend of a plain transfer does not provide; off by default.
AUTO="${AUTO_SWEEP:-false}"

BALANCE="$(cast balance "$DEPLOYER" --rpc-url "$RPC")"
echo "deployer  $DEPLOYER"
echo "relayer   $RELAYER"
echo "recipient $RECIPIENT"
echo "balance   $BALANCE wei"
if [[ "$BALANCE" == "0" ]]; then
  echo "fund the deployer with mainnet ETH first" >&2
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
cat > deployments/1.json <<JSON
{
  "chainId": 1,
  "network": "mainnet",
  "delegate": "$ADDRESS",
  "recipient": "$RECIPIENT",
  "relayer": "$RELAYER",
  "autoSweepOnReceive": $AUTO,
  "txHash": "$TXHASH",
  "deployedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
}
JSON
echo "wrote deployments/1.json"

# keep the relayer config in sync so the next step is one command
ENV_FILE="../edge/relayer/.env.mainnet"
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
