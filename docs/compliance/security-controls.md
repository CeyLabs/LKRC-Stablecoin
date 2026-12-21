# Security Controls and Compliance

The controls LKRC and LKRCSpender provide, who operates each one, and the risks that remain with the operator.

## Controls on the token

### Transfer whitelist

While the whitelist is on, a transfer goes through only when both the sender and the recipient are whitelisted, and `mint` only to a whitelisted recipient. It starts on and empty.

- `WHITELISTER_ROLE` adds and removes accounts, one at a time or in batches.
- `DEFAULT_ADMIN_ROLE` can switch the whole rule off and on with `setWhitelistEnabled`. The list is kept while it is off.
- Removing an account from the whitelist freezes its balance in place, since it can no longer send. The whitelister therefore holds a freeze power, without the ability to burn.
- The whitelist checks the sender and the recipient only. A spender in `transferFrom`, such as LKRCSpender, does not need to be listed.

### Blacklist

A blacklisted account cannot send, receive, mint, be minted to, approve, be approved, or submit a transfer on someone else's behalf.

- `BLACKLISTER_ROLE` adds and removes accounts, one at a time or in batches.
- `destroyBlackFunds(account)` burns the whole balance of a blacklisted account and emits `DestroyedBlackFunds`. It reduces total supply, so reserves must be reconciled off-chain.
- Blacklisting does not remove a role. A blacklisted minter cannot mint, but it keeps `MINTER_ROLE` and its allowance, so call `removeMinter` as well to end it for good. Other roles, such as pauser or whitelister, keep working for a blacklisted holder until revoked.

### Pause

`PAUSER_ROLE` can halt all transfers and mints on the token. Approvals, permits, role changes, list changes and `cancelAuthorization` keep working, so holders can always withdraw permissions they gave.

Burns are not paused. `destroyBlackFunds` works while the token is paused, so funds can be seized during an incident without reopening transfers, and a minter can still `burn` its own balance.

### Capped minting

A minter can mint only up to the allowance `MASTER_MINTER_ROLE` set for it, and each mint reduces that allowance. A compromised minter key is bounded by its remaining allowance. `configureMinter` replaces the allowance, so to lower one safely, remove the minter and configure it again.

### Upgrades

Both contracts are UUPS proxies. `UPGRADER_ROLE` can replace the implementation, and a new implementation can change any rule on this page. The role is held by `LKRCTimelock`: an upgrade is scheduled by the multisig, waits at least 24 hours in public and can be cancelled in that time. The admin cannot grant the role, so there is no way around the delay.

## Controls on the spender

- **Holder consent.** Only the holder, or the holder's signature, can create or revoke a delegation. The admin cannot.
- **Limits per delegation.** Executor, payee, per-spend limit, period limit and expiry are fixed when the delegation is created.
- **Owner check.** `spend` names the holder to be charged and reverts if the delegation belongs to someone else.
- **Allowance ceiling.** The holder's token allowance to the spender bounds every delegation and signed payment together. Setting it to zero stops everything.
- **Pause.** `PAUSER_ROLE` stops `spend` and `spendBySig`. Creating and revoking still work while paused.
- **Token rules still apply.** A spend fails when the token is paused, when the holder, the recipient or the spender contract is blacklisted, or when the holder or recipient is not whitelisted.

## Access control

Access is by role on both contracts. See [Governance Roles](../governance/roles.md) for the full tables. The points that matter for security:

- `DEFAULT_ADMIN_ROLE` can grant the roles it administers, including `MASTER_MINTER_ROLE` and `BLACKLISTER_ROLE`, at once. It cannot grant `UPGRADER_ROLE`.
- A role is as strong as the account holding it. A threshold or a delay exists only if the holder is a multisig or a timelock.
- Moving a role is a grant followed by a revoke. `DEFAULT_ADMIN_ROLE` has one holder and is handed over in two steps with a delay: the new admin has to accept.
- The deploy scripts default every role to the deployer when its environment variable is unset. Verify role holders on-chain after deployment.

## Risks and mitigations

### Privileged key compromise

A compromised upgrader or admin on the token can mint or move any balance. On the spender it can pull every holder's allowance, ignoring delegation limits.

Mitigations: hold `DEFAULT_ADMIN_ROLE` and `MASTER_MINTER_ROLE` in a multisig, keep `UPGRADER_ROLE` on the timelock, set an executor limit on the spender, keep signer keys on separate hardware devices, and advise holders to approve the spender for a working amount only.

### Executor key compromise

A stolen `EXECUTOR_ROLE` key can spend every platform managed delegation up to its period limit. While the whitelist is on, the funds can only go to whitelisted accounts, which can then be blacklisted.

Mitigations: keep the key in a KMS, HSM or MPC signer with its own limits, monitor spend volume and pause on anomalies, revoke the role from a compromised key, and prefer delegations with a named payee.

### Front-running of controls

Blacklisting and revoking are ordinary transactions. A holder who expects to be blacklisted can move funds first, and an executor can spend ahead of a pending revoke. Blacklist before notifying the account holder, and use the batch function when one party controls several accounts.

### Signature misuse

- Every signed message is bound to the chain id and the proxy address, carries a nonce, and works once.
- A signed `Spend` or EIP-3009 authorization moves funds with no further confirmation, so wallets should show the recipient and amount clearly.
- Anyone may submit a signature. A relayer should treat "already done" as success.
- `receiveWithAuthorization` lets a contract make sure nobody else submits a payment meant for it.

### Reentrancy

The token makes no external calls during a transfer. The spender updates its state before calling the token, and signature checks on smart accounts are read-only calls. Neither contract needs a reentrancy guard.

### Arithmetic

Solidity 0.8 reverts on overflow and underflow. The one `unchecked` block, in `mint`, runs after a check that the amount does not exceed the allowance.

### Batch size

The batch list functions loop over the whole array. A very large batch can exceed the block gas limit and revert, so split large lists into several transactions.

### Spending windows

Windows are fixed and run back to back from the delegation's creation. An executor can spend the full limit at the end of one window and again at the start of the next. Set period limits with that in mind.

### Stuck tokens

Neither contract can return tokens sent to it. While the whitelist is on this cannot happen, because the contracts are not whitelisted and `mint` checks the whitelist. It becomes possible if the whitelist is switched off.

## Practices for operators

- Verify every role holder with `hasRole` after deployment and after each change.
- Keep `PAUSER_ROLE` with an account that can act within minutes.
- Keep an incident runbook covering: pause the token, pause the spender, blacklist, remove a minter, revoke `EXECUTOR_ROLE`.
- Monitor `RoleGranted`, `RoleRevoked`, `Upgraded`, `MinterConfigured`, `WhitelistEnabledUpdated`, `Paused` and large `Transfer` and `Spent` events.
- Reconcile `totalSupply()` against reserves after every mint, burn and `destroyBlackFunds`.
- Leave `LKRC_INITIAL_SUPPLY` at 0 on mainnet and create supply through a minter.

## Practices for integrators

- Check `paused()`, `isBlacklisted` and `isWhitelisted` before sending, and handle the custom errors in the [Error Reference](../reference/errors.md).
- Follow the proxy address only. The implementation address changes on upgrade.
- Watch `Upgraded` on both proxies and review each new implementation.
- Take delegation ids from `DelegationCreated` events of final transactions.

## Related pages

- [Security Audit Checklist](../security/audit-checklist.md)
- [Governance Roles](../governance/roles.md)
- [Token Lifecycle Operations](../operations/token-lifecycle.md)
