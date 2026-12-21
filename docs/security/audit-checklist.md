# Security Audit Checklist

Points an auditor or reviewer should verify in [`contracts/LKRC.sol`](../../contracts/LKRC.sol) and [`contracts/LKRCSpender.sol`](../../contracts/LKRCSpender.sol). The [README](../../README.md) describes the intended behaviour of both contracts and is the reference for every item below.

Both contracts are deployed behind ERC1967 proxies and upgraded through UUPS. Access is role based (`AccessControlUpgradeable`). There is no owner, no constructor arguments and no `ReentrancyGuard`.

## Architecture

### Dependencies

- [ ] `@openzeppelin/contracts` and `@openzeppelin/contracts-upgradeable` are the versions pinned in `package-lock.json`, and neither has an open security advisory.
- [ ] No inherited OpenZeppelin code is modified, only overridden where the README says so (`_update`, `approve`, `permit`, `_revokeRole`, `_authorizeUpgrade`).
- [ ] The compiler version in `hardhat.config.ts` matches the pinned `pragma` in every contract.

### Inheritance

```
LKRC                               LKRCSpender
├── Initializable                  ├── Initializable
├── ERC20Upgradeable               ├── AccessControlUpgradeable
├── ERC20PermitUpgradeable         ├── PausableUpgradeable
├── PausableUpgradeable            ├── EIP712Upgradeable
├── AccessControlUpgradeable       ├── NoncesUpgradeable
└── UUPSUpgradeable                └── UUPSUpgradeable
```

### Proxy, initialization and storage

- [ ] Both implementation constructors call `_disableInitializers()`.
- [ ] `initialize` can run once, rejects zero addresses, and is called in the same transaction that deploys the proxy.
- [ ] Every state variable lives in an ERC-7201 namespace. The slot constants match `lkrc.storage.LKRC` and `lkrc.storage.LKRCSpender`.
- [ ] A new version only appends to the storage structs. `scripts/upgrade.ts` runs the OpenZeppelin layout check before any upgrade.
- [ ] `_authorizeUpgrade` is restricted to `UPGRADER_ROLE` on both contracts.

## Access control

### Roles on the token

| Role | Can do | Role admin |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role except `MINTER_ROLE`, switch the whitelist on and off | Itself |
| `MASTER_MINTER_ROLE` | `configureMinter`, `incrementMinterAllowance`, `decrementMinterAllowance`, `removeMinter` | `DEFAULT_ADMIN_ROLE` |
| `MINTER_ROLE` | `mint` up to its allowance, `burn` its own balance | `MASTER_MINTER_ROLE` |
| `PAUSER_ROLE` | `pause`, `unpause` | `DEFAULT_ADMIN_ROLE` |
| `BLACKLISTER_ROLE` | Manage the blacklist, `destroyBlackFunds` | `DEFAULT_ADMIN_ROLE` |
| `WHITELISTER_ROLE` | Manage the transfer whitelist | `DEFAULT_ADMIN_ROLE` |
| `UPGRADER_ROLE` | Upgrade the implementation | `DEFAULT_ADMIN_ROLE` |

### Roles on the spender

| Role | Can do | Role admin |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every other role | Itself |
| `EXECUTOR_ROLE` | `spend` on delegations that leave `executor` unset | `DEFAULT_ADMIN_ROLE` |
| `PAUSER_ROLE` | `pause`, `unpause` | `DEFAULT_ADMIN_ROLE` |
| `UPGRADER_ROLE` | Upgrade the implementation | `DEFAULT_ADMIN_ROLE` |

### Checks

- [ ] Every privileged function carries the `onlyRole` modifier for the role in the tables above, and no other path reaches the same state change.
- [ ] `DEFAULT_ADMIN_ROLE` and `UPGRADER_ROLE` on both contracts, and `MASTER_MINTER_ROLE` on the token, are held by a multisig. An upgrade should also pass through a timelock.
- [ ] No role is left with the deployer after deployment. The deploy scripts default every role to the deployer when its environment variable is unset.
- [ ] Moving a role is a grant followed by a revoke. Moving `DEFAULT_ADMIN_ROLE` is one step with no confirmation, so the new admin is verified before the old one renounces.
- [ ] The executor keys are held in a signer with its own limits, since `EXECUTOR_ROLE` can spend every platform managed delegation within its rules.

**Key risk:** an upgrade replaces all logic at once. A compromised `UPGRADER_ROLE` or `DEFAULT_ADMIN_ROLE` on the token can mint or move any balance, and on the spender can pull every holder's allowance. The contracts do not enforce a delay or a second approver, so the multisig and timelock above are the control.

## Token behaviour

### Transfers

- [ ] `transfer`, `transferFrom` and the EIP-3009 functions all pass through `_update`, and there is no other way to move a balance.
- [ ] `_update` blocks everything while paused.
- [ ] A transfer is refused when the sender, the recipient or the caller is blacklisted.
- [ ] While the whitelist is on, a transfer is refused unless both the sender and the recipient are whitelisted.
- [ ] `approve` and `permit` are refused when the owner or the spender is blacklisted.

### Mint and burn

- [ ] `mint` cannot exceed the caller's minter allowance, and the allowance is reduced before the mint.
- [ ] Losing `MINTER_ROLE` by any route (`removeMinter`, `revokeRole`, `renounceRole`) clears the allowance.
- [ ] `configureMinter` replaces the allowance, so a reduction made with it can be front-run by the minter. `decrementMinterAllowance` lowers it without that race and stops at zero, and `incrementMinterAllowance` raises it. Both refuse an account that is not a minter.
- [ ] `mint` applies the recipient rules the README states for the blacklist and the whitelist.
- [ ] `mint` refuses a blacklisted minter.
- [ ] `burn` only burns the caller's own balance.
- [ ] `destroyBlackFunds` only works on a blacklisted account, and works while the token is paused, as does a minter's `burn`. Transfers and mints do not.

### Signatures

- [ ] The EIP-712 domain is bound to the chain id and the proxy address.
- [ ] `permit` uses a sequential nonce shared by both of its forms. The `v, r, s` form accepts ECDSA signatures only, and the `bytes signature` form also accepts ERC-1271 signatures.
- [ ] EIP-3009 authorizations are valid only while `validAfter < block.timestamp < validBefore`, work once per nonce, and mark the nonce before the transfer.
- [ ] `receiveWithAuthorization` can only be submitted by the payee.
- [ ] `cancelAuthorization` works while paused.
- [ ] The `bytes signature` forms of the EIP-3009 functions accept ERC-1271 signatures of any length, sign the same messages as the `v, r, s` forms and share their nonces.

## Spender behaviour

### Delegations

- [ ] Only the holder, or the holder's signature, can create or revoke a delegation over their tokens.
- [ ] `createDelegation` rejects `periodLimit == 0`, `maxPerSpend > periodLimit` and an expiry that is not in the future.
- [ ] A revoke is final, and works while the spender is paused.

### Spending

- [ ] `spend` reverts unless the named `owner` is the owner of the delegation.
- [ ] `spend` reverts unless the caller is the delegation's executor, or holds `EXECUTOR_ROLE` when the executor is unset.
- [ ] Payee, expiry, per-spend limit and period limit are each enforced at their boundary values.
- [ ] The window rolls forward by whole periods, and a window is never overspent.
- [ ] A non-zero payment reference works once per holder across `spend` and `spendBySig`, and a failed spend leaves it unused.
- [ ] `spend` and `spendBySig` refuse a caller that is on the token's blacklist.
- [ ] State is updated before the token is called, and the spender never holds tokens.
- [ ] The holder's allowance to the spender bounds all delegations and signed payments together.

### Signatures

- [ ] Every signed message includes the owner and a nonce, under a domain bound to the chain id and the proxy address. All but `CancelSpend` include a deadline.
- [ ] Delegation messages use the owner's sequential nonce, and `invalidateNonce` uses up only the caller's.
- [ ] A signed payment's nonce works once per owner, payments can be paid in any order, and a failed payment leaves its nonce unused.
- [ ] `cancelSpend` and `cancelSpendBySig` mark only the owner's own nonce, and a cancelled payment cannot be paid.
- [ ] The four type hashes are distinct, so a signature for one action cannot be used for another.
- [ ] A signature cannot be replayed, on this chain or another, or against the implementation address.
- [ ] `spendBySig` moves exactly the signed amount to the signed recipient, and a non-zero payment reference works once per holder.
- [ ] A `Spend` signature that names a submitter can be submitted only by that account, and one that names the zero address by anyone.

## Known limits

These are properties of the current design, not defects in the code.

- Fixed spending windows allow up to twice the period limit across a window boundary.
- Delegation signatures share one sequential nonce per holder, so they must be submitted in the order they were signed. Signed payments do not have this limit.
- Payment references are scoped per holder, so two holders can pay the same reference.
- Blacklisting an account does not suspend a role it holds.
- Blacklisting and revoking are ordinary transactions and can be front-run.
- Neither contract can return tokens sent to it by mistake.

## Testing

- [ ] `npm test` passes, including the seeded model tests in `LKRC.invariant.test.ts` and `LKRCSpender.invariant.test.ts`.
- [ ] `npm run lint` passes with no warnings.
- [ ] The upgrade tests cover a valid next version and a version with an incompatible storage layout.

## Before mainnet

- [ ] An independent audit of the exact commit to be deployed.
- [ ] Role holders are the intended multisigs, verified on-chain after deployment with `hasRole`.
- [ ] `LKRC_INITIAL_SUPPLY` is 0, and supply is created through a minter.
- [ ] The implementation and proxy are verified on BaseScan.
- [ ] `deployments/base.json`, `deployments/base.spender.json` and `.openzeppelin/base.json` are committed.
- [ ] An incident runbook covers pausing either contract, blacklisting, removing a minter and revoking `EXECUTOR_ROLE`.
