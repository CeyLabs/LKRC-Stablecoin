# LKRC Stablecoin Token

LKRC is a Sri Lankan Rupee stablecoin. It is an ERC20 token with capped, role based minting, pausing, a blacklist, a transfer whitelist, and gasless approvals and payments by signature (EIP-2612 and EIP-3009). It is deployed behind an upgradeable proxy and aimed mainly at [Base](https://base.org).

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
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role except `MINTER_ROLE`, switch the whitelist on and off | Multisig |
| `MASTER_MINTER_ROLE` | Add and remove minters and set each one's mint allowance. Admin of `MINTER_ROLE`. | Multisig |
| `MINTER_ROLE` | `mint` up to its allowance, and `burn` from its own balance | Issuance/treasury account |
| `PAUSER_ROLE` | `pause`, `unpause` | Operations account that can react quickly |
| `BLACKLISTER_ROLE` | Manage the blacklist, `destroyBlackFunds` | Compliance account |
| `WHITELISTER_ROLE` | Manage the transfer whitelist | Compliance or onboarding account |
| `UPGRADER_ROLE` | Upgrade the implementation | Multisig behind a timelock |

The admin holds no other role by default, so it cannot mint, whitelist or upgrade until it grants itself the role (for minting, the master minter role).

### Behaviour

- **Pause** blocks transfers, mints and burns (including `destroyBlackFunds`). Approvals, role changes, list changes and `cancelAuthorization` still work while paused.
- **Blacklist** blocks transfers when the sender, the recipient or the caller (the spender in `transferFrom`, the submitter of an authorization) is listed. It also blocks approvals and permits from or to a listed account, and minting to one.
- **`destroyBlackFunds`** burns the whole balance of a blacklisted account.
- **Whitelist**: a transfer (including `transferFrom` and EIP-3009) only goes through when both the sender and the recipient are whitelisted. It starts on and empty. Mints and burns skip it.
- **Initial supply** is given in whole tokens and minted to the admin, who has to be whitelisted before moving it. The token has 18 decimals. For mainnet, leave it at 0 and mint through a minter.

### Minter allowances

Each minter may only mint up to an allowance set by `MASTER_MINTER_ROLE`, the same model as USDC's `masterMinter`. There are no minters after deployment.

- `configureMinter(minter, amount)` gives `minter` the `MINTER_ROLE` if it does not have it yet and sets its allowance to `amount` wei. It replaces the allowance rather than adding to it. Emits `MinterConfigured(minter, amount)`.
- `removeMinter(minter)` takes the role away and clears the allowance. Emits `MinterRemoved(minter)`, and reverts with `NotMinter(account)` for an account that is not a minter.
- `minterAllowance(minter)` reads what is left and `isMinter(account)` reads the role.
- Every `mint` uses up that much of the caller's allowance. A mint above it reverts with `MinterAllowanceExceeded(minter, allowance, amount)`. Burning does not give the allowance back.

`MASTER_MINTER_ROLE` is the admin of `MINTER_ROLE`, so `DEFAULT_ADMIN_ROLE` cannot grant or revoke `MINTER_ROLE` directly. It is the admin of `MASTER_MINTER_ROLE`, so it can appoint or replace the master minter (or grant the role to itself in an emergency). Losing `MINTER_ROLE` by any route (`removeMinter`, `revokeRole` or `renounceRole`) clears the allowance.

### Whitelist

- `WHITELISTER_ROLE` manages the list with `addToWhitelist`, `removeFromWhitelist`, `addToWhitelistBatch(address[])` and `removeFromWhitelistBatch(address[])`. `isWhitelisted(account)` reads it. A non-whitelisted account reverts with `AccountNotWhitelisted(account)`.
- `DEFAULT_ADMIN_ROLE` can switch the whole rule off and on with `setWhitelistEnabled(bool)`, and `isWhitelistEnabled()` reads it. While it is off, any two accounts may transfer to each other; the pause and the blacklist still apply. The list is kept and can still be edited, so switching it back on restores the same rule. Each change emits `WhitelistEnabledUpdated(enabled)`; setting the state it is already in reverts with `WhitelistEnabledUnchanged(enabled)`.

### Permit (EIP-2612)

`permit(owner, spender, value, deadline, v, r, s)` lets a holder approve a spender by signing a message that anyone may submit, so the holder's wallet needs no gas to approve. `nonces(owner)` and `DOMAIN_SEPARATOR()` are the standard ones; the domain is the token's name, version `1`, the chain and the proxy address. Like `approve`, a permit is refused when the owner or the spender is blacklisted. The transfer that uses it still goes through every rule above.

### Transfer authorizations (EIP-3009)

[EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) is the gasless payment standard USDC uses (and which Coinbase's x402 builds on). The holder signs one specific transfer and someone else submits it and pays the gas:

- `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)` can be submitted by anyone.
- `receiveWithAuthorization(...)` takes the same arguments but only `to` may submit it, reverting with `CallerNotPayee(caller, payee)` otherwise. Use it when a contract pulls the payment, so nobody can take the signature from the mempool and submit it first without the contract's own logic running.
- `cancelAuthorization(authorizer, nonce, v, r, s)` withdraws an unused authorization. It works while paused.
- `authorizationState(authorizer, nonce)` is true once a nonce has been used or cancelled.

`nonce` is any 32 random bytes the holder picks, not a counter, so several authorizations can be outstanding at once and used in any order. Each works once, only while `validAfter < block.timestamp < validBefore`. Each use emits `AuthorizationUsed(authorizer, nonce)` and each cancel `AuthorizationCanceled(authorizer, nonce)`. Reverts: `AuthorizationNotYetValid(validAfter)`, `AuthorizationExpired(validBefore)`, `AuthorizationAlreadyUsed(authorizer, nonce)` and `InvalidAuthorizationSignature()`. Smart accounts can sign through ERC-1271. A transfer that fails a token rule leaves the nonce unused.

The messages are signed under the same EIP-712 domain as `permit`:

```text
TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
CancelAuthorization(address authorizer,bytes32 nonce)
```

### What changed from the non-upgradeable version

- The constructor became `initialize(initialSupply, admin, masterMinter, pauser, blacklister, whitelister, upgrader)`, called once through the proxy.
- The single owner was split into the roles above. `Ownable` functions (`owner`, `transferOwnership`) are gone.
- `burn` now burns from the caller (who needs `MINTER_ROLE`) instead of from the owner.
- Pausing now also blocks mints and burns, not only transfers.
- Reverts use custom errors (`AccountBlacklisted(address)`, `AccountAlreadyBlacklisted(address)`, `AccountNotBlacklisted(address)`, `ZeroAddress()`, plus OpenZeppelin's) instead of revert strings.
- `ReentrancyGuard` was dropped. The token makes no external calls, so it had nothing to guard.

## Delegated spending (`LKRCSpender`)

[`contracts/LKRCSpender.sol`](contracts/LKRCSpender.sol) lets a holder delegate spending of their LKRC so that a backend can pull payments from their wallet on demand (subscriptions, bill payments, merchant top-ups) without the holder signing each one. It never holds tokens: each spend moves them straight from the holder to the recipient with `transferFrom`. Like the token, it sits behind a UUPS proxy, so holders' allowances survive upgrades.

### Flow

1. The holder calls `approve(spenderProxy, cap)` on the token. That allowance is the hard ceiling across all of their delegations.
2. The holder calls `createDelegation(executor, payee, maxPerSpend, periodLimit, period, validUntil)` and gets back an id.
3. The executor calls `spend(id, to, amount, paymentRef)` whenever a payment is due.
4. The holder stops it with `revokeDelegation(id)`, or stops everything by setting their allowance to zero.

### Delegation rules

| Field | Meaning |
| --- | --- |
| `executor` | The only address that may call `spend`. `address(0)` means any holder of `EXECUTOR_ROLE`, so the platform can rotate its keys without holders delegating again. |
| `payee` | The only allowed recipient. `address(0)` lets the executor choose the recipient, which gives the executor much more power: use it only for a trusted platform executor. |
| `maxPerSpend` | Most one `spend` may move. `0` means only `periodLimit` applies. |
| `periodLimit` | Most that may be spent per window. Must be above zero. |
| `period` | Window length in seconds. Windows run back to back from the creation time, so a monthly plan resets on the same boundary each time. `0` makes `periodLimit` a lifetime cap. |
| `validUntil` | Unix time after which the delegation stops working. `0` means no expiry. |

A non-zero `paymentRef` (an invoice or order id, for example) can be used only once per delegation, so a retried request cannot charge twice. `spendable(id)` returns what one `spend` could move right now, taking the limits, the allowance and the balance into account.

The token's own rules still apply on every spend: nothing moves while the token is paused, or when the holder, the recipient or the spender contract is blacklisted. While the whitelist is on, the holder and the recipient must also be on it. The spender contract itself does not need to be, since the whitelist checks only the sender and the recipient.

### Without gas in the holder's wallet

The spender lets the holder do steps 1, 2 and 4 by signing messages instead of sending transactions, so their wallet never needs ETH. A relayer submits the signatures and pays the gas:

1. The holder signs the token's `permit` for the spender proxy, and the relayer submits it.
2. The holder signs a `CreateDelegation` message (EIP-712), and the relayer calls `createDelegationBySig(request, deadline, signature)`. `request` holds the owner and the same six rules as `createDelegation`.
3. The executor calls `spend` as before.
4. The holder signs a `RevokeDelegation` message and anyone calls `revokeDelegationBySig(id, owner, deadline, signature)`. It works while paused, like `revokeDelegation`.

For a single payment the holder needs no delegation at all: they sign a `Spend` message for exactly that recipient and amount, and anyone calls `spendBySig(owner, to, amount, paymentRef, deadline, signature)`. It moves that one payment and nothing else, a non-zero `paymentRef` is paid only once per holder, and it stops while the spender is paused.

The signed types, under the domain `LKRCSpender`, version `1`, the chain and the spender proxy address:

```text
CreateDelegation(address owner,address executor,address payee,uint256 maxPerSpend,uint256 periodLimit,uint64 period,uint64 validUntil,uint256 nonce,uint256 deadline)
RevokeDelegation(address owner,uint256 id,uint256 nonce,uint256 deadline)
Spend(address owner,address to,uint256 amount,bytes32 paymentRef,uint256 nonce,uint256 deadline)
```

`nonce` is the holder's `nonces(owner)` on the spender (its own counter, separate from the token's permit nonce). Each accepted signature uses one up, so a signature works once and signatures must be submitted in the order they were signed. A signature is refused after its `deadline`, with any field changed, or on another chain or contract. Smart accounts can sign through ERC-1271.

A delegation by signature gives exactly what the holder signed and no more, but note what the combination allows: with `executor` and `payee` both left as `address(0)`, any `EXECUTOR_ROLE` holder can send the holder's tokens to any whitelisted wallet within the limits. Guard those keys accordingly.

### Roles

| Role | Can do |
| --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role |
| `EXECUTOR_ROLE` | Call `spend` on delegations that leave `executor` unset |
| `PAUSER_ROLE` | `pause` and `unpause` all spends. Creating and revoking delegations still work while paused. |
| `UPGRADER_ROLE` | Upgrade the implementation |

Nobody but the holder can revoke a delegation or change its rules, the admin included.

### Deploying

```bash
npm run deploy-spender:local          # dry run, deploys a throwaway token too
npm run deploy-spender:base-sepolia
```

The token address defaults to the proxy in `deployments/<network>.json` (set `LKRC_SPENDER_TOKEN` to override). Roles are set with `LKRC_SPENDER_ADMIN`, `LKRC_SPENDER_PAUSER` and `LKRC_SPENDER_UPGRADER`, and `LKRC_SPENDER_EXECUTOR` optionally gets `EXECUTOR_ROLE`. The record is written to `deployments/<network>.spender.json`.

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
- `LKRC.whitelist.test.ts` and `LKRC.whitelistSwitch.test.ts`: the transfer whitelist and the admin's switch.
- `LKRC.minterAllowance.test.ts`: `configureMinter`, `removeMinter`, and how mints use up each minter's allowance.
- `LKRC.permit.test.ts`: EIP-2612 permits.
- `LKRC.authorization.test.ts`: EIP-3009 transfers, receives and cancels, their time window and nonces, and how pause, blacklist and whitelist apply.
- `LKRC.upgrade.test.ts`: `upgradeToAndCall` called directly.
- `LKRC.invariant.test.ts`: seeded random operations checked against a model of the token.
- `LKRCSpender.test.ts`: delegations, spend limits and windows, executors, payment references, pause, and how the token's pause and blacklist apply.
- `LKRCSpender.signatures.test.ts`: delegations, revocations and single payments by signature, together with the token's permit.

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
| `LKRC_ADMIN`, `LKRC_MASTER_MINTER`, `LKRC_PAUSER`, `LKRC_BLACKLISTER`, `LKRC_WHITELISTER`, `LKRC_UPGRADER` | No | Role holders. Each defaults to the deployer. |
| `LKRC_MINTER`, `LKRC_MINTER_ALLOWANCE` | No | A minter to configure in the same run, and how many whole LKRC it may mint. Needs the deployer to be the master minter. |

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

> The token and spender already recorded in `deployments/baseSepolia*.json` were built from the earlier versioned contracts (`LKRCV2` to `LKRCV4`, `LKRCSpenderV2`), which have been merged into the single `LKRC` and `LKRCSpender`. The merged contracts use a different storage layout, so those proxies cannot be upgraded to them. Deploy fresh ones (with `LKRC_FORCE_DEPLOY=true`) to test what will go to mainnet.

### 5. Verify on BaseScan

```bash
npx hardhat verify --network baseSepolia <PROXY_ADDRESS>
```

Given the proxy address, this verifies the implementation, verifies the proxy and links the two, so BaseScan shows the token's functions under "Read as Proxy" and "Write as Proxy".

### 6. Smoke test

On the proxy's BaseScan page:

1. Under "Read as Proxy", check `name`, `symbol`, `totalSupply` and `hasRole` for each role holder.
2. Under "Write as Proxy", connect the master minter and `configureMinter` a minter, connect the whitelister and whitelist two test addresses, then connect the minter, `mint` to one of them, and `transfer` to the other.
3. Try `pause`, a transfer (it should revert with `EnforcedPause`), and `unpause`.

## Upgrading

1. Change `contracts/LKRC.sol`, or add a new contract that inherits from it. Follow the storage rules below. A new version adds a `reinitializer(2)` function (then 3, and so on) for any state it has to set up, passed as `LKRC_UPGRADE_CALL_FN`.
2. Add tests for the new behaviour and run `npm test`.
3. Run the upgrade:

   ```bash
   npm run upgrade:base-sepolia
   # or, to upgrade to a differently named contract:
   LKRC_UPGRADE_CONTRACT=LKRCNext npm run upgrade:base-sepolia
   ```

4. Verify the new implementation with the command the script prints.
5. Commit the updated `deployments/` and `.openzeppelin/` files.

The script always checks the new implementation against the deployed one first and stops if the storage layout is incompatible or the contract is not upgrade safe. What happens next depends on the signer:

- **The signer holds `UPGRADER_ROLE`** (the testnet default): the new implementation is deployed and the proxy is upgraded.
- **It does not** (the upgrader is a multisig or timelock): only the new implementation is deployed. The script prints the `upgradeToAndCall` call for the upgrader to send to the proxy.

To run an initializer in the same transaction as the upgrade, set `LKRC_UPGRADE_CALL_FN` and `LKRC_UPGRADE_CALL_ARGS` (a JSON array). The call is included in both the direct upgrade and the printed `upgradeToAndCall` data.

### Storage rules

- Never remove, reorder or change the type of a field in `LKRCStorage`. Only append.
- Put the state of a new feature in its own `@custom:storage-location erc7201:...` struct.
- Initialize new state in a `reinitializer(n)` function, not in a constructor or field initializer.
- Do not remove a parent contract that has storage.

[`contracts/mocks/LKRCV2Mock.sol`](contracts/mocks/LKRCV2Mock.sol) is a small example of a valid next version.

## Going to mainnet

A `base` network (chain id `8453`, `BASE_RPC_URL`, and `CHAIN_ID=8453` if you set `CHAIN_ID`) is configured for when that time comes. Before using it:

- Get the contracts audited.
- Give every role its own account. Put `DEFAULT_ADMIN_ROLE` and `MASTER_MINTER_ROLE` on multisigs and `UPGRADER_ROLE` on a multisig behind a timelock.
- Keep `LKRC_INITIAL_SUPPLY` at 0 and issue through minters with allowances that match the reserves you hold.
- Run static analysis, for example `slither . --filter-paths node_modules`.

## Project layout

```
contracts/LKRC.sol        Token implementation
contracts/LKRCSpender.sol Delegated spending of LKRC
contracts/mocks/          Upgrade targets used only by the tests
scripts/deploy.ts         Deploys the implementation and proxy
scripts/deploy-spender.ts Deploys the spender behind its own proxy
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
