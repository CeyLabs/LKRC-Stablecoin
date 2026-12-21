# Legacy deployment records

These files record a token and a spender deployed to Base Sepolia from the earlier versioned contracts (`LKRCV2` to `LKRCV4`, `LKRCSpenderV2`). Those sources have been merged into the single `LKRC` and `LKRCSpender`, which use a different storage layout, so these proxies cannot be upgraded to the current contracts.

| File | What it is |
| --- | --- |
| `baseSepolia.json` | The token proxy's record, as `scripts/deploy.ts` wrote it |
| `baseSepolia.spender.json` | The spender proxy's record |
| `openzeppelin-base-sepolia.json` | The OpenZeppelin upgrades manifest (`.openzeppelin/base-sepolia.json`) with the storage layouts of those implementations |

They are kept for reference only. The deploy and upgrade scripts do not read this folder, so a fresh `npm run deploy:base-sepolia` writes new records to `deployments/` and `.openzeppelin/`.
