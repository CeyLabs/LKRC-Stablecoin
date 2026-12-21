# LKRC Stablecoin Documentation

LKRC is a Sri Lankan Rupee stablecoin: an ERC20 token with capped, role based minting, a pause, a blacklist, a transfer whitelist, and gasless approvals and payments by signature. LKRCSpender adds delegated, rate limited spending on top of it. Both are deployed behind upgradeable proxies and aimed mainly at Base.

The [README](../README.md) is the most detailed reference for behaviour, deployment and upgrades. The pages here organise the same material by audience.

## Quick start

1. **[Getting Started](getting-started.md)**: setup, compilation, testing and deployment
2. **[Contract Components](architecture/contract-components.md)**: how the two contracts are built
3. **[API Reference](reference/api.md)**: every function, event and role

## Documentation sections

### For developers

- **[Getting Started](getting-started.md)**: installation, compilation, testing and deployment
- **[Contract Components](architecture/contract-components.md)**: inheritance, storage, the transfer rule, roles and events
- **[API Reference](reference/api.md)**: functions, parameters, roles and events for the token and the spender
- **[Error Reference](reference/errors.md)**: every custom error, its cause and its resolution

### For operators

- **[Token Lifecycle Operations](operations/token-lifecycle.md)**: minter setup, minting, burning, whitelist, blacklist, pause, role changes and an incident runbook
- **[Security Controls](compliance/security-controls.md)**: the controls each contract provides and the risks that remain with the operator
- **[Governance Roles](governance/roles.md)**: the roles the contracts enforce and who should hold them
- **[Governance Processes](governance/processes.md)**: target workflows for partners, mints, incidents and audits

### For integrators

- **[Exchange and dApp Integration](integration/exchanges.md)**: whitelist handling, deposits, withdrawals, error handling, monitoring and delegated payments

### For auditors

- **[Security Audit Checklist](security/audit-checklist.md)**: what to verify in both contracts

### Use cases

- **[Stablecoin Issuer Journey](use-cases/stablecoin-issuer.md)**: deployment, issuance, redemption and compliance actions
- **[Bank Integration Playbook](use-cases/bank-integration.md)**: fiat on and off ramps and settlement
- **[Enterprise Treasury Runbook](use-cases/enterprise-treasury.md)**: liquidity management and on-chain payments

## Quick reference

### Contracts

| | LKRC | LKRCSpender |
| --- | --- | --- |
| Purpose | The token | Delegated and signed spending of the token |
| Source | [`contracts/LKRC.sol`](../contracts/LKRC.sol) | [`contracts/LKRCSpender.sol`](../contracts/LKRCSpender.sol) |
| Proxy | ERC1967, UUPS | ERC1967, UUPS |
| Access | Roles (`AccessControl`) | Roles (`AccessControl`) |

- **Symbol**: `LKRC`
- **Decimals**: `18`
- **Solidity**: `0.8.28`
- **Dependencies**: OpenZeppelin Contracts and Contracts Upgradeable 5.x
- **License**: MIT

### Key features

- ERC20 with EIP-2612 `permit` and EIP-3009 transfer authorizations
- Minting capped per minter by an allowance the master minter sets
- Pause, blacklist with `destroyBlackFunds`, and a transfer whitelist the admin can switch off
- Separate roles for admin, master minter, minter, pauser, blacklister, whitelister and upgrader
- Delegated spending with per-spend and per-period limits, and single payments by signature
- Upgradeable through UUPS with ERC-7201 namespaced storage

### Core functions

| Area | Functions |
| --- | --- |
| Token operations | `transfer`, `transferFrom`, `approve`, `balanceOf` |
| Minting | `mint`, `burn`, `configureMinter`, `incrementMinterAllowance`, `decrementMinterAllowance`, `removeMinter` |
| Pause | `pause`, `unpause` |
| Blacklist | `addToBlacklist`, `removeFromBlacklist`, their batch versions, `destroyBlackFunds` |
| Whitelist | `addToWhitelist`, `removeFromWhitelist`, their batch versions, `setWhitelistEnabled` |
| Signatures | `permit`, `transferWithAuthorization`, `receiveWithAuthorization`, `cancelAuthorization` |
| Roles and upgrades | `grantRole`, `revokeRole`, `renounceRole`, `upgradeToAndCall` |
| Spender | `createDelegation`, `revokeDelegation`, `spend`, `spendBySig` and the `BySig` variants |

## Common tasks

### Build, test and deploy

```bash
npm ci
npm run build
npm test
npm run deploy:base-sepolia
npm run deploy-spender:base-sepolia
```

See [Getting Started](getting-started.md) and the README for configuration.

### Set up a minter and mint

```javascript
await token.connect(masterMinter).configureMinter(minter.address, ethers.parseUnits("1000000", 18));
await token.connect(whitelister).addToWhitelist(recipient);
await token.connect(minter).mint(recipient, ethers.parseUnits("1000", 18));
```

### Manage the lists

```javascript
await token.connect(whitelister).addToWhitelistBatch([address1, address2]);
await token.connect(blacklister).addToBlacklist(address3);
```

### Emergency pause

```javascript
await token.connect(pauser).pause();
// Later, when resolved:
await token.connect(pauser).unpause();
```

## Security considerations

- **One rule for every transfer.** Pause, blacklist and whitelist are enforced in a single internal function that every token movement passes through.
- **Roles, not an owner.** Each privileged function needs a specific role. `DEFAULT_ADMIN_ROLE` can appoint the others except the upgrader, has one holder, and is handed over in two steps with a delay.
- **Upgrades change everything, so they wait.** A new implementation can alter any rule. `UPGRADER_ROLE` is held by a timelock: every upgrade is public for at least 24 hours before it takes effect.
- **Capped minting.** A minter is limited by its allowance.
- **Signatures are single use.** Every signed message is bound to the chain, the proxy address and a nonce.

Before mainnet: assign every role to its intended holder and verify with `hasRole`, set up event monitoring, and complete an independent audit of the commit being deployed. See the [Security Audit Checklist](security/audit-checklist.md).

## Documentation map

```
docs/
├── index.md (you are here)
├── getting-started.md
├── architecture/
│   └── contract-components.md
├── operations/
│   └── token-lifecycle.md
├── compliance/
│   └── security-controls.md
├── governance/
│   ├── roles.md
│   └── processes.md
├── reference/
│   ├── api.md
│   └── errors.md
├── integration/
│   └── exchanges.md
├── security/
│   └── audit-checklist.md
└── use-cases/
    ├── stablecoin-issuer.md
    ├── bank-integration.md
    └── enterprise-treasury.md
```

## External resources

- OpenZeppelin Contracts: https://docs.openzeppelin.com/contracts/5.x/
- OpenZeppelin Upgrades: https://docs.openzeppelin.com/upgrades-plugins/
- Hardhat: https://hardhat.org/docs
- Base: https://docs.base.org
