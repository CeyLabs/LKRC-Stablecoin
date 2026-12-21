# Error Reference and Troubleshooting

Both contracts revert with custom errors, not revert strings. This page lists each error, what causes it and how to resolve it. Decode errors with the contract ABI: `ethers` exposes the name as `error.revert.name` and the arguments as `error.revert.args`.

## LKRC token errors

### Transfer rules

| Error | Cause | Resolution |
| --- | --- | --- |
| `EnforcedPause()` | The token is paused. Transfers and mints are blocked. Burns are not. | Wait for `PAUSER_ROLE` to call `unpause()`. Check `paused()`. |
| `AccountBlacklisted(account)` | `account` is the sender, the recipient or the caller of a transfer, or a party to an approval or permit, and is blacklisted. | The named account cannot take part until `BLACKLISTER_ROLE` removes it. |
| `AccountNotWhitelisted(account)` | The whitelist is on and `account` is the sender or recipient of a transfer, or the recipient of a mint, and is not whitelisted. Also raised by `removeFromWhitelist` for an account that is not listed. | Ask `WHITELISTER_ROLE` to whitelist the account. Check `isWhitelisted(account)` and `isWhitelistEnabled()`. |
| `ERC20InsufficientBalance(sender, balance, needed)` | The sender holds less than the amount. | Check `balanceOf(sender)`. |
| `ERC20InsufficientAllowance(spender, allowance, needed)` | `transferFrom` for more than the caller's allowance. | The holder calls `approve` or signs a `permit` for a higher amount. |
| `ERC20InvalidReceiver(receiver)` | Transfer or mint to the zero address. | Use a valid recipient. |
| `ERC20InvalidSpender(spender)`, `ERC20InvalidApprover(approver)` | Approval involving the zero address. | Use valid addresses. |

### Minting

| Error | Cause | Resolution |
| --- | --- | --- |
| `MinterAllowanceExceeded(minter, allowance, amount)` | `mint` for more than the minter's remaining allowance. | `MASTER_MINTER_ROLE` raises it with `incrementMinterAllowance`. Check `minterAllowance(minter)`. |
| `NotMinter(account)` | `removeMinter` on an account that is not a minter. | Check `isMinter(account)`. |
| `ZeroAllowanceChange()` | `incrementMinterAllowance` or `decrementMinterAllowance` with an amount of zero. | Pass an amount above zero. |
| `ZeroAddress()` | `configureMinter` with the zero address, or `initialize` with a zero role holder. | Use valid addresses. |
| `ZeroValueTransferByThirdParty(caller, from)` | `transferFrom` of zero tokens by someone other than `from`. | Send an amount above zero. Only the holder can make a zero-value transfer. |

### Blacklist and whitelist management

| Error | Cause | Resolution |
| --- | --- | --- |
| `AccountAlreadyBlacklisted(account)` | `addToBlacklist` on a listed account. | Nothing to do. The batch function skips listed accounts without reverting. |
| `AccountNotBlacklisted(account)` | `removeFromBlacklist` or `destroyBlackFunds` on an account that is not listed. | Blacklist the account first if funds must be destroyed. |
| `AccountAlreadyWhitelisted(account)` | `addToWhitelist` on a listed account. | Nothing to do. The batch function skips listed accounts. |
| `WhitelistEnabledUnchanged(enabled)` | `setWhitelistEnabled` with the state the whitelist is already in. | Check `isWhitelistEnabled()`. |

### Signatures

| Error | Cause | Resolution |
| --- | --- | --- |
| `ERC2612ExpiredSignature(deadline)` | A `permit` submitted after its deadline. | Sign a new permit. |
| `ERC2612InvalidSigner(signer, owner)` | The `permit` signature does not recover to `owner`: a changed field, the wrong nonce, the wrong chain or contract, or a smart account (the `v, r, s` permit accepts ECDSA only). | Sign again with `nonces(owner)` and the token's domain. A smart account uses the `bytes signature` permit, or calls `approve` directly. |
| `InvalidPermitSignature(owner)` | The `bytes signature` permit was not accepted: a changed field, the wrong nonce, the wrong chain or contract, the wrong signer, or a smart account's ERC-1271 check rejected it. | Sign again with `nonces(owner)` and the token's domain. |
| `AuthorizationNotYetValid(validAfter)` | An EIP-3009 authorization submitted at or before `validAfter`. | Wait until after `validAfter`. |
| `AuthorizationExpired(validBefore)` | Submitted at or after `validBefore`. | Sign a new authorization. |
| `AuthorizationAlreadyUsed(authorizer, nonce)` | The nonce was used or cancelled. | Sign with a fresh random nonce. Check `authorizationState(authorizer, nonce)`. |
| `InvalidAuthorizationSignature()` | The EIP-3009 signature does not match the message, or a smart account's ERC-1271 check rejected it. | Check every field, the type hash and the domain. A smart account signature longer than 65 bytes needs the `bytes signature` form. |
| `CallerNotPayee(caller, payee)` | `receiveWithAuthorization` called by someone other than `to`. | The payee submits it, or use `transferWithAuthorization`. |

## LKRCSpender errors

### Creating and revoking

| Error | Cause | Resolution |
| --- | --- | --- |
| `InvalidLimits()` | `periodLimit == 0` or `maxPerSpend > periodLimit` when creating a delegation, or `setExecutorLimit` with a limit and no period, or a period and no limit. | Fix the limits. |
| `InvalidExpiry()` | `validUntil` is not zero and not in the future. | Use a future time, or `0` for no expiry. |
| `DelegationNotFound(id)` | No delegation has this id. | Take ids from `DelegationCreated` events. |
| `NotDelegationOwner(id, caller)` | Someone other than the owner tried to revoke. | Only the owner, or the owner's signature, can revoke. |
| `DelegationIsRevoked(id)` | The delegation is already revoked. | A revoke is final. Create a new delegation. |

### Spending

| Error | Cause | Resolution |
| --- | --- | --- |
| `EnforcedPause()` | The spender is paused. | Wait for `unpause()`. |
| `OwnerMismatch(id, expected, actual)` | The `owner` passed to `spend` is not the owner of delegation `id`. | The id in your records points at another holder's delegation. Re-read the id from the `DelegationCreated` event for this holder. Do not retry with `actual`. |
| `NotExecutor(id, caller)` | The caller is not the delegation's executor, or lacks `EXECUTOR_ROLE` when the executor is unset. | Call from the right account. Check `isExecutor(id, account)`. |
| `NotSubmitter(submitter, caller)` | The holder's `Spend` signature names a submitter and the caller of `spendBySig` is someone else. | Submit from the named account. |
| `CallerBlacklisted(caller)` | The caller of `spend` or `spendBySig` is on the token's blacklist. | The account cannot spend until `BLACKLISTER_ROLE` removes it. |
| `DelegationExpired(id)` | The current time is past `validUntil`. | The holder creates a new delegation. |
| `PayeeNotAllowed(id, to)` | The delegation names a payee and `to` is a different address. | Pay the named payee. |
| `ZeroAddress()` | `to` or `owner` is the zero address. | Use valid addresses. |
| `ZeroAmount()` | `amount` is zero. | Use an amount above zero. |
| `PerSpendLimitExceeded(id, amount, maxPerSpend)` | `amount` is above the per-spend limit. | Split the payment or use a smaller amount. |
| `PeriodLimitExceeded(id, amount, available)` | `amount` is more than the current window has left. | Spend up to `available`, or wait for the next window. Check `spendable(id)`. |
| `PaymentRefAlreadyUsed(owner, paymentRef)` | The holder already used this reference, through `spend` on any of their delegations or through `spendBySig`. | This alone does not mean the order was paid: a holder can use a reference up with a payment of their own. Check `isPaymentRefPaid(owner, paymentRef, to, amount)`. If it is true, the payment was made and must not be retried. If it is false, treat the order as unpaid and charge it under a new reference. |
| `ExecutorLimitExceeded(amount, available)` | The spend is on a platform managed delegation and the executor limit has only `available` left in this window. | Spend up to `available`, wait for the next window, or have the admin raise the limit with `setExecutorLimit`. |

A spend can also fail with a token error passed through from `transferFrom`, most often `ERC20InsufficientAllowance`, `ERC20InsufficientBalance`, `AccountNotWhitelisted`, `AccountBlacklisted` or the token's `EnforcedPause`.

### Signatures

| Error | Cause | Resolution |
| --- | --- | --- |
| `SignatureExpired(deadline)` | Submitted after the deadline. | Sign again with a later deadline. |
| `InvalidSignature(owner)` | The signature does not match: a changed field, the wrong nonce, the wrong chain or contract, or the wrong signer. Also raised when a `CreateDelegation` or `RevokeDelegation` signature was already used or voided with `invalidateNonce`, since the counter has moved on. | Sign again with the current `nonces(owner)` and the spender's domain. If the action already happened, treat it as done. |
| `SpendNonceAlreadyUsed(owner, nonce)` | The signed payment under this nonce was already paid, or the holder cancelled it. Also raised by `cancelSpend` and `cancelSpendBySig` for such a nonce. | Check `SpendNonceUsed` and `SpendCanceled` events to see which. For a new payment the holder signs again with a fresh random nonce. |

## Errors shared by both contracts

| Error | Cause | Resolution |
| --- | --- | --- |
| `AccessControlUnauthorizedAccount(account, neededRole)` | The caller lacks the role the function needs. | Call from an account with the role. Check `hasRole(role, account)`. |
| `AccessControlBadConfirmation()` | `renounceRole` with a confirmation address that is not the caller. | Pass the caller's own address. |
| `AccessControlEnforcedDefaultAdminRules()` | `grantRole` or `revokeRole` used on `DEFAULT_ADMIN_ROLE`. | Use `beginDefaultAdminTransfer` and `acceptDefaultAdminTransfer`. |
| `AccessControlEnforcedDefaultAdminDelay(schedule)` | An admin handover accepted, or the admin role renounced, before the delay has passed. | Wait until `schedule`. |
| `AccessControlInvalidDefaultAdmin(account)` | `acceptDefaultAdminTransfer` called by an account that is not the pending admin. | Call it from the new admin. |
| `ExpectedPause()` | `unpause()` while not paused. | Nothing to do. |
| `InvalidInitialization()` | `initialize` called a second time, or on the implementation. | Initialization happens once, through the proxy. |
| `UUPSUnauthorizedCallContext()` | An upgrade function called on the implementation address. | Call the proxy. |
| `ERC1967InvalidImplementation(implementation)` | Upgrade to an address with no code. | Deploy the implementation first. |

## Common scenarios

### A transfer fails

1. `paused()` is true: the token is paused.
2. `isBlacklisted` is true for the sender, the recipient or the caller.
3. `isWhitelistEnabled()` is true and `isWhitelisted` is false for the sender or the recipient.
4. The balance or allowance is too low.

```javascript
const [paused, whitelistOn] = await Promise.all([token.paused(), token.isWhitelistEnabled()]);
for (const account of [from, to]) {
  console.log(account, {
    blacklisted: await token.isBlacklisted(account),
    whitelisted: await token.isWhitelisted(account),
  });
}
```

### A mint fails

Check, in order: the caller holds `MINTER_ROLE` (`isMinter`), the caller is not blacklisted, its allowance covers the amount (`minterAllowance`), the recipient is whitelisted while the whitelist is on, the recipient is not blacklisted, and the token is not paused.

### A spend fails

Call `spendable(id)` first. If it is zero, the delegation is revoked, expired, out of window allowance, or the holder's allowance or balance is zero, or the spender is paused. If it is above zero and the spend still fails, check the token's own rules for the holder and the recipient.

### A relayed signature fails with `InvalidSignature`

Anyone may submit a signature, so it may already have been used. Check whether the intended state exists (the delegation was created, the payment was made) before asking the holder to sign again.

### Decoding an error in a frontend

```javascript
try {
  await token.transfer(to, amount);
} catch (error) {
  const name = error.revert?.name;
  if (name === "AccountNotWhitelisted") showMessage("This address is not approved to hold LKRC.");
  else if (name === "AccountBlacklisted") showMessage("This account is restricted.");
  else if (name === "EnforcedPause") showMessage("Transfers are paused. Try again later.");
  else if (name === "ERC20InsufficientBalance") showMessage("Insufficient balance.");
  else throw error;
}
```

## See also

- [API Reference](api.md)
- [Contract Components](../architecture/contract-components.md)
- [README](../../README.md)
