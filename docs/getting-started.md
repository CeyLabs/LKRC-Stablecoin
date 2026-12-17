# Getting Started with LKRC Stablecoin

LKRC is deployed as an upgradeable UUPS proxy. The [README](../README.md) is the up to date guide and covers everything needed to work with the project:

- [Setup](../README.md#setup)
- [Build, test and lint](../README.md#build-test-and-lint)
- [Deploying to Base Sepolia](../README.md#deploying-to-base-sepolia), including the environment file, verification and a smoke test
- [Upgrading](../README.md#upgrading) and the storage rules a new version has to follow
- [Roles](../README.md#roles) and [what changed from the non-upgradeable version](../README.md#what-changed-from-the-non-upgradeable-version)

## Quick start

```bash
git clone https://github.com/CeyLabs/LKRC-Stablecoin.git
cd LKRC-Stablecoin
npm install
npm run build
npm test
```

## Interacting with a deployed token

Always use the proxy address. It is recorded in `deployments/<network>.json` after a deployment.

```ts
import hre from "hardhat";

const { ethers } = await hre.network.create("baseSepolia");
const token = await ethers.getContractAt("LKRC", "<PROXY_ADDRESS>");

await token.mint("<RECIPIENT>", ethers.parseEther("1000")); // needs MINTER_ROLE
await token.pause(); // needs PAUSER_ROLE
await token.addToBlacklist("<ACCOUNT>"); // needs BLACKLISTER_ROLE
await token.grantRole(await token.MINTER_ROLE(), "<NEW_MINTER>"); // needs DEFAULT_ADMIN_ROLE
```
