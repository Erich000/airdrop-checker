# Deploying the relayer

Testnet staging runs on the Tencent Cloud box `106.53.96.106` (Ubuntu 24.04, Docker)
behind a Cloudflare quick tunnel, because a mainland IP on 80/443 needs ICP filing
and the domain is on DNSPod rather than Cloudflare.

## Layout on the server

```
/opt/relayer/          synced copy of this directory (env NOT synced)
/opt/relayer/.env      secrets + chain config, chmod 600
cf-relayer.service     systemd unit running `cloudflared tunnel --url http://127.0.0.1:8787`
airdrop-relayer        docker image, container `relayer`, host port 127.0.0.1:8787
```

## Redeploy after a code change

```bash
rsync -az -e "ssh -i ~/.ssh/airdrop_relayer_ed25519" \
  --exclude node_modules --exclude '.env*' --exclude '*.key' \
  ./ ubuntu@106.53.96.106:/opt/relayer/

ssh -i ~/.ssh/airdrop_relayer_ed25519 ubuntu@106.53.96.106 '
  cd /opt/relayer &&
  docker build -q -t airdrop-relayer . &&
  docker rm -f relayer &&
  docker run -d --name relayer --restart unless-stopped \
    --env-file /opt/relayer/.env -p 127.0.0.1:8787:8787 airdrop-relayer'
```

## Tunnel URL

```bash
ssh ubuntu@106.53.96.106 'grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" ~/cf-relayer.log | tail -1'
```

**A quick tunnel gets a new hostname whenever `cloudflared` restarts.** After a
change, update two places and bump `app.js?v=`:

1. `index.html` CSP `connect-src`
2. `RELAY.url` in `app.js` when the batch path is switched on

For production, use a stable origin instead: a named Cloudflare tunnel on a domain
that is on Cloudflare, a Hong Kong/overseas box with its own certificate, or a
filed domain pointing at the box.

## Tests

```bash
npm run selftest                                     # local anvil, 18 assertions
RELAY_URL=https://<tunnel> node sepolia-smoke.mjs    # real Sepolia, 19 assertions
RELAY_URL=https://<tunnel> node browser-smoke.mjs    # real page + real relayer, 10 assertions
```

## Mainnet (not deployed yet)

`contracts/deploy-mainnet.sh` deploys with recipient `0x9FC141c559a8D667FD035D90ee3b961bEf758594`
and writes `contracts/deployments/1.json`. It needs `contracts/.mainnet.deployer.key`
funded with real ETH.

Measured on a mainnet fork with real USDC/USDT (block 26,541,934) and priced at
the mainnet gas prices observed on 2026-12-02 (0.12 gwei — three RPCs agreed):

| action | gas used | @0.12 gwei | @5 gwei | @20 gwei |
|---|---|---|---|---|
| deploy delegate | 526,191 | 0.000063 ETH | 0.0026 ETH | 0.0105 ETH |
| first claim (2 tokens + ETH, type-4) | 176,479 | 0.000021 ETH | 0.00088 ETH | 0.0035 ETH |
| repeat claim (type-2, no signature) | 84,879 | 0.000010 ETH | 0.00042 ETH | 0.0017 ETH |

Gas on mainnet moves by two orders of magnitude, so treat any funding number as
"recheck the gas price on the day". Cap `MAX_GAS` and keep the relayer balance small: a spike to 100+ gwei makes a
single claim cost more than many wallets hold, and an over-funded hot wallet is
just extra risk.

Mainnet relayer needs its own `.env.mainnet` with the mainnet delegate, mainnet
token list, and `RELAYER_KEY`; restart the container with that file.
