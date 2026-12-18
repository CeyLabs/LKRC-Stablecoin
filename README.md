# LKRC Stablecoin Token

LKRC is a Sri Lankan Rupee stablecoin. It is an ERC20 token with role based minting, pausing and blacklisting, deployed behind an upgradeable proxy and aimed mainly at [Base](https://base.org).

> This is a proof of concept. It has not been audited. Do not use it to hold real value.

## Architecture

The token is two contracts:

| Contract | What it is | Changes on upgrade |
| --- | --- | --- |
| Proxy (`ERC1967Proxy`) | The token address users and integrators interact with. Holds all balances, roles and other state. | Never |
| Implementation ([`contracts/LKRC.sol`](contracts/LKRC.sol)) | The logic. Built on OpenZeppelin's upgradeable contracts. | Replaced |

Upgrades use the UUPS pattern (ERC-1822 / ERC-1967): the upgrade function lives in the implementation and is restricted to `UPGRADER_ROLE`. All state is kept in ERC-7201 namespaced storage, so a new version can add variables without colliding with existing ones.

### Roles

| Role | Can do | Suggested holder in production |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role | Multisig |
| `MINTER_ROLE` | `mint`, and `burn` from its own balance | Issuance/treasury account |
| `PAUSER_ROLE` | `pause`, `unpause` | Operations account that can react quickly |
| `BLACKLISTER_ROLE` | Manage the blacklist, `destroyBlackFunds` | Compliance account |
| `UPGRADER_ROLE` | Upgrade the implementation | Multisig behind a timelock |

The admin holds no other role by default, so it cannot mint or upgrade until it grants itself the role.

### Behaviour

- **Pause** blocks transfers, mints and burns (including `destroyBlackFunds`). Approvals, role changes and blacklist changes still work while paused.
- **Blacklist** blocks transfers when the sender, the recipient or the caller of `transferFrom` is listed. It also blocks approvals from or to a listed account, and minting to one.
- **`destroyBlackFunds`** burns the whole balance of a blacklisted account.
- **Initial supply** is given in whole tokens and minted to the admin. The token has 18 decimals.

### What changed from the non-upgradeable version

- The constructor became `initialize(initialSupply, admin, minter, pauser, blacklister, upgrader)`, called once through the proxy.
- The single owner was split into the roles above. `Ownable` functions (`owner`, `transferOwnership`) are gone.
- `burn` now burns from the caller (who needs `MINTER_ROLE`) instead of from the owner.
- Pausing now also blocks mints and burns, not only transfers.
- Reverts use custom errors (`AccountBlacklisted(address)`, `AccountAlreadyBlacklisted(address)`, `AccountNotBlacklisted(address)`, `ZeroAddress()`, plus OpenZeppelin's) instead of revert strings.
- `ReentrancyGuard` was dropped. The token makes no external calls, so it had nothing to guard.

## Requirements

- Node.js 22.10 or newer
- npm

## Setup

```bash
npm install
cp .env.example .env   # only needed for live networks
```

## Build, test and lint

```bash
npm run build   # compile with Hardhat
npm test        # run the test suite
npm run lint    # solhint, prettier and the TypeScript type check (run the build first)
npm run format  # fix formatting
```

The tests in [`test/`](test) are split by area:

- `LKRC.test.ts`: the main flows, including upgrades through the OpenZeppelin plugin and the storage layout checks.
- `LKRC.erc20.test.ts`: transfers, approvals, mint and burn, with boundary values and zero addresses.
- `LKRC.access.test.ts`: initialization, role management, and every privileged function against every other caller.
- `LKRC.compliance.test.ts`: pause, blacklist and `destroyBlackFunds`, and how they interact.
- `LKRC.upgrade.test.ts`: `upgradeToAndCall` called directly.
- `LKRC.invariant.test.ts`: seeded random operations checked against a model of the token.

Run `npm test -- --coverage` for a coverage report.

## Deploying to Base Sepolia

| | |
| --- | --- |
| Network name in Hardhat | `baseSepolia` |
| Chain id | `84532` |
| Public RPC | `https://sepolia.base.org` |
| Explorer | https://sepolia.basescan.org |
| Gas token | Base Sepolia ETH |

### 1. Get a funded deployer account

Create a throwaway wallet and fund it with Base Sepolia ETH from a Base Sepolia faucet (the [Base docs](https://docs.base.org) list several). A deployment costs a small fraction of a testnet ETH.

### 2. Fill in `.env`

| Variable | Required | Meaning |
| --- | --- | --- |
| `BASE_SEPOLIA_RPC_URL` | Yes | RPC endpoint. The public one works but is rate limited. |
| `CHAIN_ID` | No | Chain id, which must match the RPC endpoint. Defaults to the id of the selected network (`84532` here). |
| `DEPLOYER_PRIVATE_KEY` | Yes | Key of the funded deployer account. |
| `ETHERSCAN_API_KEY` | For verification | [Etherscan API key](https://etherscan.io/apidashboard). One key covers BaseScan. |
| `LKRC_INITIAL_SUPPLY` | No | Whole LKRC minted to the admin. Defaults to `0`. |
| `LKRC_ADMIN`, `LKRC_MINTER`, `LKRC_PAUSER`, `LKRC_BLACKLISTER`, `LKRC_UPGRADER` | No | Role holders. Each defaults to the deployer. |

If you would rather not keep the key in a file, store it in Hardhat's encrypted keystore instead: `npx hardhat keystore set DEPLOYER_PRIVATE_KEY`.

### 3. Dry run locally

```bash
npm run deploy:local
```

This deploys to an in-memory network and prints the addresses, which confirms the configuration before spending testnet gas.

### 4. Deploy

```bash
npm run deploy:base-sepolia
```

The script deploys the implementation, deploys the proxy, and calls `initialize` in the same transaction as the proxy deployment. It then prints both addresses and writes:

- `deployments/baseSepolia.json`: the proxy and implementation addresses, role holders and initial supply.
- `.openzeppelin/base-sepolia.json`: the storage layout of the deployed implementation. The upgrade check compares against it.

Commit both files. **The proxy address is the token address.**

The script refuses to run again while `deployments/baseSepolia.json` exists. Set `LKRC_FORCE_DEPLOY=true` to deploy a second, separate token.

### 5. Verify on BaseScan

```bash
npx hardhat verify --network baseSepolia <PROXY_ADDRESS>
```

Given the proxy address, this verifies the implementation, verifies the proxy and links the two, so BaseScan shows the token's functions under "Read as Proxy" and "Write as Proxy".

### 6. Smoke test

On the proxy's BaseScan page:

1. Under "Read as Proxy", check `name`, `symbol`, `totalSupply` and `hasRole` for each role holder.
2. Under "Write as Proxy", connect the minter and `mint` to a test address, then `transfer` from it.
3. Try `pause`, a transfer (it should revert with `EnforcedPause`), and `unpause`.

## Upgrading

1. Change `contracts/LKRC.sol`, or add a new contract that inherits from it. Follow the storage rules below.
2. Add tests for the new behaviour and run `npm test`.
3. Run the upgrade:

   ```bash
   npm run upgrade:base-sepolia
   # or, to upgrade to a differently named contract:
   LKRC_UPGRADE_CONTRACT=LKRCV2 npm run upgrade:base-sepolia
   ```

4. Verify the new implementation with the command the script prints.
5. Commit the updated `deployments/` and `.openzeppelin/` files.

The script always checks the new implementation against the deployed one first and stops if the storage layout is incompatible or the contract is not upgrade safe. What happens next depends on the signer:

- **The signer holds `UPGRADER_ROLE`** (the testnet default): the new implementation is deployed and the proxy is upgraded.
- **It does not** (the upgrader is a multisig or timelock): only the new implementation is deployed. The script prints the `upgradeToAndCall` call for the upgrader to send to the proxy.

To run an initializer in the same transaction as the upgrade, set `LKRC_UPGRADE_CALL_FN` and `LKRC_UPGRADE_CALL_ARGS` (a JSON array). The call is included in both the direct upgrade and the printed `upgradeToAndCall` data.

### V2: transfer whitelist

[`contracts/LKRCV2.sol`](contracts/LKRCV2.sol) is the second implementation. On top of everything in V1 it only lets a transfer (including `transferFrom`) through when both the sender and the recipient are whitelisted, and reverts with `AccountNotWhitelisted(account)` otherwise. Mints and burns are not affected, and the pause and blacklist still apply.

- `WHITELISTER_ROLE` manages the list with `addToWhitelist`, `removeFromWhitelist`, `addToWhitelistBatch(address[])` and `removeFromWhitelistBatch(address[])`. `isWhitelisted(account)` reads it.
- `initializeV2(whitelister, initialAccounts)` grants `WHITELISTER_ROLE` and whitelists the first accounts. It runs once and only from `UPGRADER_ROLE`.

Once the proxy points at V2, nobody can transfer until they are whitelisted, so upgrade and seed the list in one transaction:

```bash
LKRC_UPGRADE_CONTRACT=LKRCV2 \
LKRC_UPGRADE_CALL_FN=initializeV2 \
LKRC_UPGRADE_CALL_ARGS='["0xWhitelister", ["0xHolder1", "0xHolder2"]]' \
npm run upgrade:base-sepolia
```

### Storage rules

- Never remove, reorder or change the type of a field in `LKRCStorage`. Only append.
- Put the state of a new feature in its own `@custom:storage-location erc7201:...` struct.
- Initialize new state in a `reinitializer(n)` function, not in a constructor or field initializer.
- Do not remove a parent contract that has storage.

[`contracts/mocks/LKRCV2Mock.sol`](contracts/mocks/LKRCV2Mock.sol) is a small example of a valid next version.

## Going to mainnet

A `base` network (chain id `8453`, `BASE_RPC_URL`, and `CHAIN_ID=8453` if you set `CHAIN_ID`) is configured for when that time comes. Before using it:

- Get the contracts audited.
- Give every role its own account. Put `DEFAULT_ADMIN_ROLE` on a multisig and `UPGRADER_ROLE` on a multisig behind a timelock.
- Run static analysis, for example `slither . --filter-paths node_modules`.

## Project layout

```
contracts/LKRC.sol        Token implementation (V1)
contracts/LKRCV2.sol      V2 implementation: adds the transfer whitelist
contracts/mocks/          Upgrade targets used only by the tests
scripts/deploy.ts         Deploys the implementation and proxy
scripts/upgrade.ts        Validates and performs an upgrade
test/LKRC.test.ts         Test suite
hardhat.config.ts         Compiler, network and verification settings
.env.example              Sample environment file
docs/                     Background documentation
```

## Documentation

- [Documentation Index](docs/index.md)
- [Getting Started Guide](docs/getting-started.md)
- [Architecture: Contract Components](docs/architecture/contract-components.md)
- [Operations: Token Lifecycle](docs/operations/token-lifecycle.md)
- [Compliance: Security Controls](docs/compliance/security-controls.md)

Parts of `docs/` were written for the earlier single-owner, non-upgradeable contract. Where they disagree with this README or the contract source, this README and the source are correct.

### Persona-Specific Use Cases

- [Stablecoin Issuer Journey](docs/use-cases/stablecoin-issuer.md)
- [Bank Integration Playbook](docs/use-cases/bank-integration.md)
- [Enterprise Treasury Runbook](docs/use-cases/enterprise-treasury.md)
