# API Reference

Functions, events and roles of the two contracts: the token [`LKRC`](../../contracts/LKRC.sol) and [`LKRCSpender`](../../contracts/LKRCSpender.sol). Call every function on the proxy address. Reverts are custom errors, listed in the [Error Reference](errors.md).

## LKRC token

| | |
| --- | --- |
| Name | `LKRC Token` |
| Symbol | `LKRC` |
| Decimals | `18` |
| Solidity | `0.8.28` |
| Base | OpenZeppelin Contracts Upgradeable 5.x |
| Proxy | ERC1967, upgraded through UUPS |

### Initialization

#### `initialize(uint256 initialSupply, uint48 adminDelay, address admin, address masterMinter, address pauser, address blacklister, address whitelister, address upgrader)`

Called once, in the transaction that deploys the proxy. Grants one role to each address, sets `adminDelay` as the wait in seconds for an admin handover, makes `UPGRADER_ROLE` its own admin and mints `initialSupply` whole tokens to `admin`. Reverts with `ZeroAddress()` if any address is zero. The transfer whitelist starts on and empty, and there are no minters.

### ERC20

| Function | Notes |
| --- | --- |
| `name()`, `symbol()`, `decimals()`, `totalSupply()`, `balanceOf(account)`, `allowance(owner, spender)` | Standard views |
| `transfer(to, value)` | Moves the caller's tokens. Subject to the transfer rule below. |
| `transferFrom(from, to, value)` | Moves `from`'s tokens using the caller's allowance. Subject to the transfer rule. |
| `approve(spender, value)` | Sets an allowance. Reverts when the caller or `spender` is blacklisted. Works while paused. |

**Transfer rule.** A transfer reverts when:

- the token is paused (`EnforcedPause`),
- the sender, the recipient or the caller is blacklisted (`AccountBlacklisted`),
- the whitelist is on and the sender or the recipient is not whitelisted (`AccountNotWhitelisted`).

### Minting and burning

#### `mint(address to, uint256 amount)`

`MINTER_ROLE`. Mints `amount` (in wei) to `to` and reduces the caller's minter allowance by `amount`.

Reverts when `amount` exceeds the allowance (`MinterAllowanceExceeded`), when the whitelist is on and `to` is not whitelisted (`AccountNotWhitelisted`), when `to` or the calling minter is blacklisted (`AccountBlacklisted`), or while paused. A blacklisted minter keeps its role and allowance, so it can mint again if it is removed from the blacklist. Use `removeMinter` to end it for good.

#### `burn(uint256 amount)`

`MINTER_ROLE`. Burns `amount` from the caller's own balance. Does not restore minter allowance. Works while paused.

#### `configureMinter(address minter, uint256 minterAllowedAmount)`

`MASTER_MINTER_ROLE`. Grants `MINTER_ROLE` to `minter` if it does not hold it, and sets its allowance to `minterAllowedAmount`. This replaces the allowance, it does not add to it. Emits `MinterConfigured`.

#### `incrementMinterAllowance(address minter, uint256 increment)`

`MASTER_MINTER_ROLE`. Adds `increment` wei to what `minter` may still mint. Reverts with `NotMinter` if the account is not a minter and with `ZeroAllowanceChange` for zero. Emits `MinterAllowanceIncremented`.

#### `decrementMinterAllowance(address minter, uint256 decrement)`

`MASTER_MINTER_ROLE`. Takes `decrement` wei off what `minter` may still mint, stopping at zero. Reverts with `NotMinter` if the account is not a minter and with `ZeroAllowanceChange` for zero. Emits `MinterAllowanceDecremented` with the amount actually taken off.

Use this to lower an allowance. `configureMinter` replaces it, so a minter that mints just before the change lands can mint the old allowance and then the new one.

#### `removeMinter(address minter)`

`MASTER_MINTER_ROLE`. Revokes `MINTER_ROLE` and clears the allowance. Reverts with `NotMinter` if the account is not a minter. Emits `MinterRemoved`.

#### Views

| Function | Returns |
| --- | --- |
| `minterAllowance(minter)` | Wei the minter may still mint |
| `isMinter(account)` | Whether the account holds `MINTER_ROLE` |

### Pause

| Function | Role | Effect |
| --- | --- | --- |
| `pause()` | `PAUSER_ROLE` | Blocks transfers and mints. `burn` and `destroyBlackFunds` still work. |
| `unpause()` | `PAUSER_ROLE` | Resumes them |
| `paused()` | Anyone | Current state |

Approvals, permits, role changes, list changes and `cancelAuthorization` still work while paused.

### Blacklist

All state-changing functions need `BLACKLISTER_ROLE`.

| Function | Effect |
| --- | --- |
| `addToBlacklist(account)` | Lists the account. Reverts with `AccountAlreadyBlacklisted` if it is listed. |
| `removeFromBlacklist(account)` | Unlists the account. Reverts with `AccountNotBlacklisted` if it is not listed. |
| `addToBlacklistBatch(accounts)` | Lists each account, skipping ones already listed |
| `removeFromBlacklistBatch(accounts)` | Unlists each account, skipping ones not listed |
| `destroyBlackFunds(blackListedUser)` | Burns the whole balance of a blacklisted account. Emits `DestroyedBlackFunds`. |
| `isBlacklisted(account)` | Whether the account is listed |

### Whitelist

| Function | Role | Effect |
| --- | --- | --- |
| `addToWhitelist(account)` | `WHITELISTER_ROLE` | Lists the account. Reverts with `AccountAlreadyWhitelisted` if it is listed. |
| `removeFromWhitelist(account)` | `WHITELISTER_ROLE` | Unlists the account. Reverts with `AccountNotWhitelisted` if it is not listed. |
| `addToWhitelistBatch(accounts)` | `WHITELISTER_ROLE` | Lists each account, skipping ones already listed |
| `removeFromWhitelistBatch(accounts)` | `WHITELISTER_ROLE` | Unlists each account, skipping ones not listed |
| `setWhitelistEnabled(enabled)` | `DEFAULT_ADMIN_ROLE` | Switches the whitelist rule on or off. Reverts with `WhitelistEnabledUnchanged` if it is already in that state. |
| `isWhitelisted(account)` | Anyone | Whether the account is listed |
| `isWhitelistEnabled()` | Anyone | Whether the rule is on. True after deployment. |

The list is kept while the rule is off and can still be edited, so switching it back on restores the same rule.

### EIP-2612 permit

#### `permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)`

Sets `owner`'s allowance for `spender` from `owner`'s ECDSA signature. Anyone may submit it. Reverts when `owner` or `spender` is blacklisted, when the deadline has passed (`ERC2612ExpiredSignature`) or when the signature does not match (`ERC2612InvalidSigner`).

#### `permit(address owner, address spender, uint256 value, uint256 deadline, bytes signature)`

The same, with the signature as bytes of any length. An account without code signs with ECDSA (65 bytes: `r`, `s`, `v`). An account with code is asked through ERC-1271, so Safes and passkey wallets can use it. It signs the same message and uses the same nonce as the `v, r, s` version. Reverts with `InvalidPermitSignature(owner)` when the signature is not accepted.

`PERMIT_TYPEHASH` is the hash of `Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)`. `nonces(owner)` returns the next permit nonce and `DOMAIN_SEPARATOR()` the signing domain: name `LKRC Token`, version `1`, the chain id and the proxy address.

### EIP-3009 authorizations

Typed data for all three functions is signed under the same domain as `permit`. `nonce` is any 32 bytes the holder picks, so several authorizations can be outstanding at once.

| Function | Who may submit | Effect |
| --- | --- | --- |
| `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)` | Anyone | Moves `value` from `from` to `to` |
| `receiveWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)` | Only `to` | Same. Use it when a contract pulls the payment, so nobody else can submit the signature first. |
| `cancelAuthorization(authorizer, nonce, v, r, s)` | Anyone | Marks an unused nonce as used. Works while paused. |
| `authorizationState(authorizer, nonce)` | Anyone | Whether the nonce was used or cancelled |

An authorization is valid only while `validAfter < block.timestamp < validBefore`, and works once. The transfer follows the transfer rule, and a transfer that fails leaves the nonce unused. Each of the three functions also exists with `bytes signature` in place of `v, r, s`, for example `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, signature)`. Both forms sign the same message and share the same nonces. Signatures may come from an EOA or from a smart account through ERC-1271. A smart account signature of 65 bytes fits either form, and a longer one needs the `bytes signature` form.

An EOA that has delegated to code under EIP-7702 counts as an account with code in every function that takes `bytes`, and in the `v, r, s` EIP-3009 functions: its signature is then checked by that code through ERC-1271, not against its own key. Only the `v, r, s` `permit` still checks the key directly.

Both forms of a function share a name, so select one by its full signature, for example `token["permit(address,address,uint256,uint256,bytes)"](...)` in ethers.

Type strings:

```
TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
CancelAuthorization(address authorizer,bytes32 nonce)
```

### Roles

| Function | Notes |
| --- | --- |
| `hasRole(role, account)` | Whether the account holds the role |
| `getRoleAdmin(role)` | The role that grants and revokes `role` |
| `grantRole(role, account)`, `revokeRole(role, account)` | Callable by the role's admin |
| `renounceRole(role, callerConfirmation)` | Gives up the caller's own role. For `DEFAULT_ADMIN_ROLE` it only works after a handover to the zero address has waited out the delay. |
| `beginDefaultAdminTransfer(newAdmin)` | `DEFAULT_ADMIN_ROLE`. Starts a handover of the admin role. There is one admin at a time, and `grantRole` refuses this role. |
| `acceptDefaultAdminTransfer()` | The new admin. Completes the handover once `defaultAdminDelay()` seconds have passed. |
| `cancelDefaultAdminTransfer()` | `DEFAULT_ADMIN_ROLE`. Calls a pending handover off. |
| `defaultAdmin()`, `pendingDefaultAdmin()`, `defaultAdminDelay()` | The admin, a pending handover with the time it can be accepted, and the delay. |
| `changeDefaultAdminDelay(newDelay)`, `rollbackDefaultAdminDelayChange()` | `DEFAULT_ADMIN_ROLE`. Changes the delay, itself after a wait. |

| Role constant | Admin |
| --- | --- |
| `DEFAULT_ADMIN_ROLE` | Itself |
| `MASTER_MINTER_ROLE`, `PAUSER_ROLE`, `BLACKLISTER_ROLE`, `WHITELISTER_ROLE` | `DEFAULT_ADMIN_ROLE` |
| `UPGRADER_ROLE` | Itself, so the admin cannot grant it and skip the timelock |
| `MINTER_ROLE` | `MASTER_MINTER_ROLE` |

Prefer `configureMinter` over `grantRole(MINTER_ROLE, ...)`: a minter granted directly has an allowance of zero.

### Upgrades

#### `upgradeToAndCall(address newImplementation, bytes data)`

`UPGRADER_ROLE`. Points the proxy at a new implementation and, if `data` is not empty, calls it on the proxy in the same transaction. Use [`scripts/upgrade.ts`](../../scripts/upgrade.ts), which checks the storage layout first. In production the role is held by the timelock, so the call is scheduled there and executed after its delay.

### Events

| Event | Indexed |
| --- | --- |
| `Transfer(from, to, value)` | `from`, `to` |
| `Approval(owner, spender, value)` | `owner`, `spender` |
| `MinterConfigured(minter, minterAllowedAmount)` | `minter` |
| `MinterAllowanceIncremented(minter, increment, newAllowance)` | `minter` |
| `MinterAllowanceDecremented(minter, decrement, newAllowance)` | `minter` |
| `MinterRemoved(oldMinter)` | `oldMinter` |
| `AddedToBlacklist(account)`, `RemovedFromBlacklist(account)` | `account` |
| `DestroyedBlackFunds(blackListedUser, balance)` | `blackListedUser` |
| `AddedToWhitelist(account)`, `RemovedFromWhitelist(account)` | `account` |
| `WhitelistEnabledUpdated(enabled)` | None |
| `AuthorizationUsed(authorizer, nonce)`, `AuthorizationCanceled(authorizer, nonce)` | `authorizer`, `nonce` |
| `Paused(account)`, `Unpaused(account)` | None |
| `RoleGranted(role, account, sender)`, `RoleRevoked(role, account, sender)` | All three |
| `Upgraded(implementation)` | `implementation` |

## LKRCSpender

Lets a holder delegate rate limited spending of their LKRC, or sign a single payment. The holder first approves the spender proxy on the token. That allowance is the ceiling across all of the holder's delegations and signed payments.

### Initialization

#### `initialize(address token_, address admin, address pauser, address upgrader, uint48 adminDelay, uint256 executorLimit_, uint64 executorLimitPeriod_)`

Called once through the proxy. Sets the token (the LKRC proxy), grants the three roles, sets the admin handover delay and the executor limit (see `setExecutorLimit`), and makes `UPGRADER_ROLE` its own admin. `EXECUTOR_ROLE` is granted afterwards by the admin. Reverts with `ZeroAddress()` if any address is zero.

### Delegations

#### `createDelegation(address executor, address payee, uint256 maxPerSpend, uint256 periodLimit, uint64 period, uint64 validUntil) → uint256 id`

Creates a delegation over the caller's tokens. Ids start at 1.

| Parameter | Meaning |
| --- | --- |
| `executor` | The only address that may call `spend`. `address(0)` means any holder of `EXECUTOR_ROLE`. |
| `payee` | The only allowed recipient. `address(0)` lets the executor choose. |
| `maxPerSpend` | Most one spend may move. `0` means only `periodLimit` applies. Must not exceed `periodLimit`. |
| `periodLimit` | Most that may be spent per window. Must be above zero. |
| `period` | Window length in seconds. `0` makes `periodLimit` a lifetime cap. |
| `validUntil` | Unix time after which the delegation stops working. `0` means no expiry. |

Reverts with `InvalidLimits()` or `InvalidExpiry()`. Works while paused.

#### `revokeDelegation(uint256 id)`

Permanently stops a delegation. Only its owner may call it. Works while paused.

#### `spend(uint256 id, address owner, address to, uint256 amount, bytes32 paymentRef)`

Moves `amount` of the delegation owner's tokens to `to`. The caller must be the delegation's executor, or hold `EXECUTOR_ROLE` when the executor is unset.

`owner` is the holder the caller means to charge. The call reverts with `OwnerMismatch` when the delegation belongs to someone else. Pass the holder from your own records, not the one read back from `getDelegation(id)`.

A non-zero `paymentRef` works once per holder, across all of the holder's delegations and `spendBySig`. Pass `bytes32(0)` to skip that check. A used reference is not proof of payment: confirm an order with `isPaymentRefPaid(owner, paymentRef, to, amount)` or from the `Spent` event.

Checks run in this order: not paused, delegation exists, owner matches, not revoked, caller is the executor, caller is not on the token's blacklist, not expired, `to` is allowed, `amount` is above zero and within `maxPerSpend`, the reference is unused, the executor limit has room (platform managed delegations only), the amount fits the current window, and finally the token transfer.

### Actions by signature

The holder signs an EIP-712 message under the spender's domain (name `LKRCSpender`, version `1`, the chain id, the spender proxy address) and anyone may submit it. `CreateDelegation` and `RevokeDelegation` carry the holder's current `nonces(owner)` value, a counter, and a `deadline`. `Spend` carries a `deadline` and any 32 bytes the holder picks as its nonce, used once per holder, so several signed payments can be outstanding and be paid in any order. `CancelSpend` names the nonce it withdraws and has no deadline. Signatures may be ECDSA, or ERC-1271 signatures of any length.

| Function | Effect |
| --- | --- |
| `createDelegationBySig(DelegationRequest request, uint256 deadline, bytes signature) → uint256 id` | Creates the delegation in `request`. `request` holds `owner`, `executor`, `payee`, `maxPerSpend`, `periodLimit`, `period` and `validUntil`. |
| `revokeDelegationBySig(uint256 id, address owner, uint256 deadline, bytes signature)` | Revokes delegation `id`. Works while paused. |
| `spendBySig(SpendRequest request, bytes signature)` | `request` holds `owner`, `to`, `amount`, `paymentRef`, `submitter`, `nonce` and `deadline`. Moves exactly `amount` from `owner` to `to`, once (`SpendNonceAlreadyUsed` when the nonce was paid or cancelled). No delegation is involved. `submitter` is optional: the zero address lets anyone submit, any other address lets only that account submit (`NotSubmitter` otherwise). A non-zero `paymentRef` works once per holder, counting `spend` as well. Reverts with `CallerBlacklisted` when the submitter is on the token's blacklist. |
| `cancelSpend(bytes32 nonce)` | Called by the holder. Marks the caller's `nonce` as used, so the payment signed under it can no longer be paid. Works while paused. |
| `cancelSpendBySig(address owner, bytes32 nonce, bytes signature)` | Same, from the holder's `CancelSpend` signature. Works while paused. |
| `invalidateNonce()` | Called by the holder. Uses up the caller's current `nonces` value, which voids a `CreateDelegation` or `RevokeDelegation` message they signed and that was not submitted yet. Works while paused. |

Type strings:

```
CreateDelegation(address owner,address executor,address payee,uint256 maxPerSpend,uint256 periodLimit,uint64 period,uint64 validUntil,uint256 nonce,uint256 deadline)
RevokeDelegation(address owner,uint256 id,uint256 nonce,uint256 deadline)
Spend(address owner,address to,uint256 amount,bytes32 paymentRef,address submitter,bytes32 nonce,uint256 deadline)
CancelSpend(address owner,bytes32 nonce)
```

### Views

| Function | Returns |
| --- | --- |
| `token()` | The LKRC proxy the spender pulls from |
| `getDelegation(id)` | The stored `Delegation`: `owner`, `executor`, `payee`, `validUntil`, `period`, `periodStart`, `revoked`, `maxPerSpend`, `periodLimit`, `spentInPeriod`. `spentInPeriod` and `periodStart` are as of the last spend, so use `spendable` for what is available now. Reverts with `DelegationNotFound(id)` for an unknown id. |
| `spendable(id)` | Most one `spend` could move now: the smallest of what the limits leave, the holder's allowance and the holder's balance. `0` when revoked, expired or paused. Does not check the token's own pause, blacklist or whitelist. |
| `isExecutor(id, account)` | Whether `account` may call `spend` on `id` |
| `isPaymentRefUsed(owner, paymentRef)` | Whether a holder already used a reference, through `spend` or `spendBySig`. It does not say who was paid or how much. |
| `isPaymentRefPaid(owner, paymentRef, to, amount)` | Whether the holder paid exactly `amount` to `to` under the reference. Use this to confirm an order. |
| `executorLimit()` | `(limit, period, available)`: the cap on `EXECUTOR_ROLE` spending per window, the window in seconds, and what can still be spent now. `limit` 0 means no cap. |
| `nextDelegationId()` | The id the next delegation will get. Every id from 1 below it exists. |
| `isSpendNonceUsed(owner, nonce)` | Whether a signed payment's nonce was paid or cancelled |
| `nonces(owner)` | The holder's next nonce for `CreateDelegation` and `RevokeDelegation` messages |
| `DOMAIN_SEPARATOR()`, `eip712Domain()` | The EIP-712 signing domain |
| `paused()`, `hasRole(role, account)` | Pause state and roles |

### Admin

| Function | Role | Effect |
| --- | --- | --- |
| `pause()`, `unpause()` | `PAUSER_ROLE` | Stops and restarts `spend` and `spendBySig`. Creating and revoking still work while paused. |
| `grantRole`, `revokeRole` | `DEFAULT_ADMIN_ROLE` | Manages `EXECUTOR_ROLE` and `PAUSER_ROLE`. `UPGRADER_ROLE` is its own admin. The admin role itself moves through `beginDefaultAdminTransfer` and `acceptDefaultAdminTransfer`, as on the token. |
| `setExecutorLimit(limit, period)` | `DEFAULT_ADMIN_ROLE` | Caps what all `EXECUTOR_ROLE` holders together may spend on platform managed delegations to `limit` wei per `period` seconds, and starts a fresh window. `(0, 0)` removes the cap. A spend beyond it reverts with `ExecutorLimitExceeded(amount, available)`. |
| `upgradeToAndCall(newImplementation, data)` | `UPGRADER_ROLE` | UUPS upgrade |

### Events

| Event | When | Indexed |
| --- | --- | --- |
| `DelegationCreated(id, owner, executor, payee, maxPerSpend, periodLimit, period, validUntil)` | A delegation was created, by transaction or signature | `id`, `owner`, `executor` |
| `DelegationRevoked(id, owner)` | A delegation was revoked | `id`, `owner` |
| `Spent(id, owner, to, executor, amount, paymentRef)` | `spend` moved tokens | `id`, `owner`, `to` |
| `SpentBySig(owner, to, submitter, amount, paymentRef)` | `spendBySig` moved tokens | `owner`, `to` |
| `SpendNonceUsed(owner, nonce)` | `spendBySig` paid the payment signed under `nonce` | `owner`, `nonce` |
| `SpendCanceled(owner, nonce)` | The holder withdrew the payment signed under `nonce` | `owner`, `nonce` |
| `NonceInvalidated(owner, nonce)` | `invalidateNonce` used up the holder's counter value `nonce` | `owner` |
| `ExecutorLimitUpdated(limit, period)` | The admin set the executor limit, also at initialization | None |

Plus OpenZeppelin's `Paused`, `Unpaused`, `RoleGranted`, `RoleRevoked`, `Upgraded`, `Initialized` and the admin handover events. A backend can rebuild every delegation from `DelegationCreated` and `DelegationRevoked`, and reconcile payments from `Spent` and `SpentBySig`.

## Integration tips

- Amounts are in wei: `1 LKRC = 10 ** 18`.
- Take a delegation's id from the `DelegationCreated` event of a final transaction, not from `nextDelegationId()` or a simulated call.
- A relayer that submits a signature should treat "already done" as success, since anyone may submit the same signature first.
- Read `isWhitelistEnabled()` and `isWhitelisted(account)` before sending to a new address.
- Keep allowances to the spender at a working amount. The allowance bounds what a delegation or a signed payment can move.
