# LKRC Stablecoin Token

LKRC is a Sri Lankan Rupee stablecoin. It is an ERC20 token with capped, role based minting, pausing, a blacklist, a transfer whitelist, and gasless approvals and payments by signature (EIP-2612 and EIP-3009). It is deployed behind an upgradeable proxy and aimed mainly at [Base](https://base.org).

The repository has two contracts:

- **[`LKRC`](contracts/LKRC.sol)**, the token itself. See [Architecture](#architecture) below.
- **[`LKRCSpender`](contracts/LKRCSpender.sol)**, which lets holders delegate limited, revocable spending of their LKRC to a payments backend, and lets a relayer submit payments the holder signed so their wallet needs no gas. See [Delegated spending](#delegated-spending-lkrcspender).

Each sits behind its own UUPS proxy, with its own roles and pause switch.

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
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role except `MINTER_ROLE` and `UPGRADER_ROLE`, switch the whitelist on and off. One account at a time, handed over in two steps with a delay. | Multisig |
| `MASTER_MINTER_ROLE` | Add and remove minters and set each one's mint allowance. Admin of `MINTER_ROLE`. | Multisig |
| `MINTER_ROLE` | `mint` up to its allowance, and `burn` from its own balance | Issuance/treasury account |
| `PAUSER_ROLE` | `pause`, `unpause` | Operations account that can react quickly |
| `BLACKLISTER_ROLE` | Manage the blacklist, `destroyBlackFunds` | Compliance account |
| `WHITELISTER_ROLE` | Manage the transfer whitelist | Compliance or onboarding account |
| `UPGRADER_ROLE` | Upgrade the implementation. It is its own admin: only a holder can grant or revoke it. | The timelock ([`LKRCTimelock`](contracts/LKRCTimelock.sol)), with a multisig as its proposer |

**Admin handover.** There is one admin at a time, and `grantRole(DEFAULT_ADMIN_ROLE, ...)` is refused. To hand the role over, the admin calls `beginDefaultAdminTransfer(newAdmin)`, and after the delay set at deployment (`defaultAdminDelay()`), the new admin calls `acceptDefaultAdminTransfer()`. Until then the admin can call it off with `cancelDefaultAdminTransfer()`. A mistyped address cannot take the role, because it cannot accept. Renouncing takes the same two steps, with the zero address as the new admin. This is OpenZeppelin's `AccessControlDefaultAdminRules`, on the token and on the spender.

**Upgrades wait.** `UPGRADER_ROLE` is meant for the timelock alone. The admin cannot grant it, so not even the admin Safe can upgrade without the delay. An upgrade is scheduled on the timelock, stays visible on chain for its delay (24 hours by default) and can be cancelled in that time. See [Upgrading through the timelock](#upgrading-through-the-timelock).

**Zero-value transfers.** `transfer(to, 0)` by the holder works as in any ERC-20. A `transferFrom(from, to, 0)` by anyone else reverts with `ZeroValueTransferByThirdParty(caller, from)`. It needs no allowance, so without this rule anyone could write `Transfer` events between two holders into their history, which is how address-poisoning scams work.

The admin holds no other role by default, so it cannot mint, whitelist or upgrade until it grants itself the role (for minting, the master minter role).

### Behaviour

- **Pause** blocks transfers and mints. Burns are not paused: `destroyBlackFunds` and a minter's `burn` of its own balance still work, so funds can be seized during an incident without unpausing every transfer. Approvals, role changes, list changes and `cancelAuthorization` also still work while paused.
- **Blacklist** is managed by `BLACKLISTER_ROLE` with `addToBlacklist`, `removeFromBlacklist`, `addToBlacklistBatch(address[])` and `removeFromBlacklistBatch(address[])` (the batch versions skip accounts already in the state asked for). `isBlacklisted(account)` (or `blacklist(account)`) reads it. It blocks transfers when the sender, the recipient or the caller (the spender in `transferFrom`, the submitter of an authorization) is listed. It also blocks approvals and permits from or to a listed account, and minting to one or by one. A blacklisted minter keeps its role and allowance, so `removeMinter` is still needed to end it for good.
- **`destroyBlackFunds(account)`** burns the whole balance of a blacklisted account and emits `DestroyedBlackFunds(account, amount)`.
- **Whitelist**: a transfer (including `transferFrom` and EIP-3009) only goes through when both the sender and the recipient are whitelisted. It starts on and empty. `mint` needs a whitelisted recipient too, and reverts with `AccountNotWhitelisted(to)` otherwise, so new tokens only reach an account that can move them. Burns skip it, and so does the initial supply minted to the admin at deployment.
- **Initial supply** is given in whole tokens and minted to the admin, who has to be whitelisted before moving it. The token has 18 decimals. For mainnet, leave it at 0 and mint through a minter.

### Minter allowances

Each minter may only mint up to an allowance set by `MASTER_MINTER_ROLE`, the same model as USDC's `masterMinter`. There are no minters after deployment.

- `configureMinter(minter, amount)` gives `minter` the `MINTER_ROLE` if it does not have it yet and sets its allowance to `amount` wei. It replaces the allowance rather than adding to it. Emits `MinterConfigured(minter, amount)`.
- `incrementMinterAllowance(minter, amount)` adds `amount` wei to what an existing minter may still mint, and `decrementMinterAllowance(minter, amount)` takes it off, stopping at zero. Use these to change a minter's allowance. `configureMinter` replaces the allowance, so a minter that mints just before a reduction lands could mint the old allowance and then the new one. After a decrement it can never have minted more than it was already allowed. They emit `MinterAllowanceIncremented(minter, increment, newAllowance)` and `MinterAllowanceDecremented(minter, decrement, newAllowance)`, and revert with `NotMinter(account)` for an account that is not a minter and `ZeroAllowanceChange()` for an amount of zero. To stop a minter that is not trusted, use `removeMinter` or the blacklist, since no call can take back an allowance before the minter uses it.
- `removeMinter(minter)` takes the role away and clears the allowance. Emits `MinterRemoved(minter)`, and reverts with `NotMinter(account)` for an account that is not a minter.
- `minterAllowance(minter)` reads what is left and `isMinter(account)` reads the role.
- Every `mint` uses up that much of the caller's allowance. A mint above it reverts with `MinterAllowanceExceeded(minter, allowance, amount)`. Burning does not give the allowance back.

`MASTER_MINTER_ROLE` is the admin of `MINTER_ROLE`, so `DEFAULT_ADMIN_ROLE` cannot grant or revoke `MINTER_ROLE` directly. It is the admin of `MASTER_MINTER_ROLE`, so it can appoint or replace the master minter (or grant the role to itself in an emergency). Losing `MINTER_ROLE` by any route (`removeMinter`, `revokeRole` or `renounceRole`) clears the allowance.

### Whitelist

- `WHITELISTER_ROLE` manages the list with `addToWhitelist`, `removeFromWhitelist`, `addToWhitelistBatch(address[])` and `removeFromWhitelistBatch(address[])`. `isWhitelisted(account)` reads it. A non-whitelisted account reverts with `AccountNotWhitelisted(account)`.
- `DEFAULT_ADMIN_ROLE` can switch the whole rule off and on with `setWhitelistEnabled(bool)`, and `isWhitelistEnabled()` reads it. While it is off, any two accounts may transfer to each other; the pause and the blacklist still apply. The list is kept and can still be edited, so switching it back on restores the same rule. Each change emits `WhitelistEnabledUpdated(enabled)`; setting the state it is already in reverts with `WhitelistEnabledUnchanged(enabled)`.

### Permit (EIP-2612)

`permit(owner, spender, value, deadline, v, r, s)` lets a holder approve a spender by signing a message that anyone may submit, so the holder's wallet needs no gas to approve. `nonces(owner)` and `DOMAIN_SEPARATOR()` are the standard ones; the domain is the token's name, version `1`, the chain and the proxy address. Like `approve`, a permit is refused when the owner or the spender is blacklisted. The transfer that uses it still goes through every rule above.

`permit(owner, spender, value, deadline, signature)` is the same with the signature as `bytes` of any length, so smart accounts can use it too. An account without code signs with ECDSA (65 bytes: `r`, `s`, `v`), and an account with code, such as a Safe or a passkey wallet, is asked through ERC-1271. It signs the same message and uses the same nonce as the `v, r, s` version, and reverts with `InvalidPermitSignature(owner)` when the signature is not accepted. `PERMIT_TYPEHASH` is public.

### Transfer authorizations (EIP-3009)

[EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) is the gasless payment standard USDC uses (and which Coinbase's x402 builds on). The holder signs one specific transfer and someone else submits it and pays the gas:

- `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)` can be submitted by anyone.
- `receiveWithAuthorization(...)` takes the same arguments but only `to` may submit it, reverting with `CallerNotPayee(caller, payee)` otherwise. Use it when a contract pulls the payment, so nobody can take the signature from the mempool and submit it first without the contract's own logic running.
- `cancelAuthorization(authorizer, nonce, v, r, s)` withdraws an unused authorization. It works while paused.
- `authorizationState(authorizer, nonce)` is true once a nonce has been used or cancelled.
- Each of the three also exists with `bytes signature` in place of `v, r, s`, as in USDC v2.2: `transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, signature)`, `receiveWithAuthorization(..., signature)` and `cancelAuthorization(authorizer, nonce, signature)`. They sign the same messages and share the same nonces.

`nonce` is any 32 random bytes the holder picks, not a counter, so several authorizations can be outstanding at once and used in any order. Each works once, only while `validAfter < block.timestamp < validBefore`. Each use emits `AuthorizationUsed(authorizer, nonce)` and each cancel `AuthorizationCanceled(authorizer, nonce)`. Reverts: `AuthorizationNotYetValid(validAfter)`, `AuthorizationExpired(validBefore)`, `AuthorizationAlreadyUsed(authorizer, nonce)` and `InvalidAuthorizationSignature()`. Smart accounts sign through ERC-1271: a 65 byte signature fits either form, and a longer one (a multi-owner Safe, a passkey wallet) needs the `bytes signature` form. A transfer that fails a token rule leaves the nonce unused.

An EOA that has delegated to code under EIP-7702 counts as an account with code in every function that takes `bytes`, and in the `v, r, s` EIP-3009 functions: its signature is then checked by that code through ERC-1271, not against its own key. Only the `v, r, s` `permit` still checks the key directly.

Both forms of a function have the same name, so a client has to pick one by its full signature, for example `token["permit(address,address,uint256,uint256,bytes)"](...)` in ethers.

The messages are signed under the same EIP-712 domain as `permit`:

```text
TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)
CancelAuthorization(address authorizer,bytes32 nonce)
```

### What changed from the non-upgradeable version

- The constructor became `initialize(initialSupply, adminDelay, admin, masterMinter, pauser, blacklister, whitelister, upgrader)`, called once through the proxy. `adminDelay` is the wait, in seconds, between starting an admin handover and accepting it.
- The single owner was split into the roles above. `Ownable` functions (`owner`, `transferOwnership`) are gone.
- `burn` now burns from the caller (who needs `MINTER_ROLE`) instead of from the owner.
- Pausing now also blocks mints and burns, not only transfers.
- Reverts use custom errors (`AccountBlacklisted(address)`, `AccountAlreadyBlacklisted(address)`, `AccountNotBlacklisted(address)`, `ZeroAddress()`, plus OpenZeppelin's) instead of revert strings.
- `ReentrancyGuard` was dropped. The token makes no external calls, so it had nothing to guard.

## Delegated spending (`LKRCSpender`)

[`contracts/LKRCSpender.sol`](contracts/LKRCSpender.sol) lets a holder hand out limited, revocable permission to spend their LKRC, so a backend can pull payments from their wallet on demand (subscriptions, bill payments, merchant top-ups) without the holder signing each one. It also takes one-off payments signed by the holder, so a relayer can move them without the holder's wallet ever needing ETH.

It is a separate contract from the token, with its own proxy, roles and pause switch:

| Contract | What it is | Changes on upgrade |
| --- | --- | --- |
| Spender proxy (`ERC1967Proxy`) | The address holders approve on the token and every integration calls. Holds every delegation, nonce and used payment reference. | Never |
| Implementation ([`contracts/LKRCSpender.sol`](contracts/LKRCSpender.sol)) | The logic. UUPS, like the token, restricted to its own `UPGRADER_ROLE`. | Replaced |

Because holders approve the proxy, their allowances and delegations survive upgrades. State lives in the ERC-7201 namespace `lkrc.storage.LKRCSpender`.

The spender never holds tokens. Every payment is a single `transferFrom(holder, recipient, amount)` on the token, so it is limited by three things at once:

1. The holder's token **allowance** to the spender proxy. This is the hard ceiling across all of the holder's delegations and signed payments together. Setting it to zero stops everything immediately.
2. The **delegation's rules** (for `spend`) or the **holder's signature** (for `spendBySig`).
3. The **token's own rules**: nothing moves while the token is paused, or when the holder, the recipient or the spender contract is blacklisted. The spender also refuses a blacklisted caller itself (`CallerBlacklisted`), since the token only sees the spender contract as the caller. While the whitelist is on, the holder and the recipient must be on it. The spender contract does not need to be whitelisted, since the whitelist checks only the sender and the recipient.

### Two ways to pay

| | Delegation + `spend` | `spendBySig` |
| --- | --- | --- |
| Use for | Recurring or on-demand payments: subscriptions, bills, top-ups | One payment of a known amount to a known recipient |
| Holder signs | Once, when the delegation is created | Every payment |
| Who submits | The executor named in the delegation (or any `EXECUTOR_ROLE` holder) | Anyone (a relayer), or only the submitter the holder named |
| Limits | Per spend, per period, expiry, fixed payee | Exactly the amount and recipient signed |
| Replay protection | Optional `paymentRef`, once per holder | A nonce the holder picks, used once, plus an optional `paymentRef` once per holder (shared with `spend`) |
| Taking it back | `revokeDelegation` | `cancelSpend(nonce)` before it is paid |

### Flow with a delegation

1. The holder calls `approve(spenderProxy, cap)` on the token, or signs a `permit` for it.
2. The holder calls `createDelegation(executor, payee, maxPerSpend, periodLimit, period, validUntil)`, or signs a `CreateDelegation` message for a relayer to submit. They get back a delegation id (ids start at 1).
3. The executor calls `spend(id, owner, to, amount, paymentRef)` whenever a payment is due, naming the holder it means to charge.
4. The holder stops it with `revokeDelegation(id)` (or a signed `RevokeDelegation`), or stops everything by setting their allowance to zero.

### Delegation rules

| Field | Meaning |
| --- | --- |
| `executor` | The only address that may call `spend`. `address(0)` means any holder of `EXECUTOR_ROLE`, so the platform can rotate its keys without holders delegating again. |
| `payee` | The only allowed recipient. `address(0)` lets the executor choose the recipient, which gives the executor much more power: use it only for a trusted platform executor. |
| `maxPerSpend` | Most one `spend` may move. `0` means only `periodLimit` applies. Must not be above `periodLimit`. |
| `periodLimit` | Most that may be spent per window. Must be above zero. |
| `period` | Window length in seconds. `0` makes `periodLimit` a lifetime cap. |
| `validUntil` | Unix time after which the delegation stops working. `0` means no expiry. Must be in the future when the delegation is created. |

Creating a delegation with `periodLimit == 0` or `maxPerSpend > periodLimit` reverts with `InvalidLimits()`, and a `validUntil` that is not in the future reverts with `InvalidExpiry()`. A delegation cannot be edited: to change its rules, revoke it and create a new one. A revoke is final.

**Spending windows.** Windows run back to back from the moment the delegation was created, in fixed steps of `period` seconds. A delegation created at 10:00 with `period = 86400` resets at 10:00 every day. A "monthly" plan is a fixed number of seconds (for example 30 days, `2592000`), not a calendar month, so it drifts against calendar dates. Unused allowance does not carry over to the next window, and windows with no spends are skipped over.

**What `spend` checks**, in this order, and the error each one raises:

| Check | Error |
| --- | --- |
| The spender is not paused | `EnforcedPause()` |
| The delegation exists | `DelegationNotFound(id)` |
| `owner` is the delegation's owner | `OwnerMismatch(id, expected, actual)` |
| It is not revoked | `DelegationIsRevoked(id)` |
| The caller is its executor (or holds `EXECUTOR_ROLE` when `executor` is unset) | `NotExecutor(id, caller)` |
| The caller is not on the token's blacklist | `CallerBlacklisted(caller)` |
| It has not expired | `DelegationExpired(id)` |
| `to` is not zero and is the payee, if one is set | `ZeroAddress()`, `PayeeNotAllowed(id, to)` |
| `amount` is above zero and within `maxPerSpend` | `ZeroAmount()`, `PerSpendLimitExceeded(id, amount, maxPerSpend)` |
| The holder has not paid this non-zero `paymentRef` before | `PaymentRefAlreadyUsed(owner, paymentRef)` |
| `amount` fits in what is left of the current window | `PeriodLimitExceeded(id, amount, available)` |
| The token transfer succeeds (allowance, balance, token rules) | The token's error, for example `ERC20InsufficientAllowance` or `AccountNotWhitelisted` |

A failed spend changes nothing: the payment reference stays unused and the window's total is not touched.

**Naming the owner.** Ids are handed out in the order delegations are created, so which delegation gets an id depends on how transactions are ordered. An id predicted from `nextDelegationId()` or from a simulated call, or read from a block that is later reorganised, can end up naming another holder's delegation. `spend` therefore takes the `owner` the caller means to charge and reverts with `OwnerMismatch` when the delegation belongs to someone else. Pass the holder from your own records, not the owner read back from `getDelegation(id)`, which would always match. Take ids from the `DelegationCreated` event of a final transaction.

**Payment references.** `paymentRef` is any 32 bytes the caller chooses, typically a hash of an invoice or order id. A non-zero reference can be paid only once per holder, across all of the holder's delegations and `spendBySig`, so a backend that retries a request cannot charge twice, even on another delegation. Another holder may pay the same reference. Pass `bytes32(0)` to skip the check. `isPaymentRefUsed(owner, paymentRef)` tells you whether a holder has used one.

**Confirming a payment.** A used reference does not prove that the order was paid. A holder can use a reference up themselves, for example with a tiny payment to their own wallet on a delegation they control, and the platform's `spend` then reverts with `PaymentRefAlreadyUsed`. So never mark an order as paid because its reference is used or because that error came back. Confirm it with `isPaymentRefPaid(owner, paymentRef, to, amount)`, which is true only when that holder paid exactly that amount to that recipient under the reference, or from the `Spent` or `SpentBySig` event with the expected `to` and `amount`.

**Before charging**, `spendable(id)` returns the most one `spend` could move right now: the smallest of what the per-spend and window limits leave, the holder's allowance to the spender and the holder's balance. It returns 0 for a revoked or expired delegation and while the spender is paused. It does not check the token's pause, blacklist or whitelist, so a spend can still fail on those.

### Without gas in the holder's wallet

The holder can do every step by signing EIP-712 messages instead of sending transactions. A relayer submits them and pays the gas:

1. The holder signs the token's `permit` for the spender proxy, and the relayer submits it.
2. The holder signs a `CreateDelegation` message, and the relayer calls `createDelegationBySig(request, deadline, signature)`. `request` is a `DelegationRequest`: the `owner` plus the same six rules as `createDelegation`. It returns the new id, which is also in the `DelegationCreated` event.
3. The executor calls `spend` as before.
4. The holder signs a `RevokeDelegation` message and anyone calls `revokeDelegationBySig(id, owner, deadline, signature)`.

For a single payment the holder needs no delegation at all: they sign a `Spend` message for exactly that recipient and amount, and anyone calls `spendBySig(request, signature)`, where `request` holds the signed fields: `owner`, `to`, `amount`, `paymentRef`, `submitter`, `nonce` and `deadline`. It moves that one payment and nothing else. `submitter` is optional and part of what the holder signs: with the zero address anyone may submit the signature, and with any other address only that account may (`NotSubmitter(submitter, caller)` otherwise). Name a submitter when a contract takes the payment as one step of its own call, so nobody can submit the signature on its own first and make that call revert. A non-zero `paymentRef` can be paid only once per holder (`PaymentRefAlreadyUsed(owner, paymentRef)` otherwise, and `isPaymentRefUsed(owner, paymentRef)` reads it). The record is shared with `spend`, so a reference paid on a delegation cannot be paid again by signature, or the other way round. The submitter must not be on the token's blacklist (`CallerBlacklisted(caller)`). The holder must still have approved the spender on the token.

The signed types, under the domain name `LKRCSpender`, version `1`, the chain id and the spender proxy address (`DOMAIN_SEPARATOR()` returns it):

```text
CreateDelegation(address owner,address executor,address payee,uint256 maxPerSpend,uint256 periodLimit,uint64 period,uint64 validUntil,uint256 nonce,uint256 deadline)
RevokeDelegation(address owner,uint256 id,uint256 nonce,uint256 deadline)
Spend(address owner,address to,uint256 amount,bytes32 paymentRef,address submitter,bytes32 nonce,uint256 deadline)
CancelSpend(address owner,bytes32 nonce)
```

`CREATE_DELEGATION_TYPEHASH`, `REVOKE_DELEGATION_TYPEHASH`, `SPEND_TYPEHASH` and `CANCEL_SPEND_TYPEHASH` are public constants with the hashes of these strings.

**Nonces.** The two kinds of message use two kinds of nonce, and every signature works once.

- `CreateDelegation` and `RevokeDelegation` carry the holder's `nonces(owner)` on the spender: a counter, separate from the token's permit nonce. Each accepted message uses one up, so these must be submitted in the order they were signed. `invalidateNonce()` uses up the caller's current value without doing anything else, which voids a delegation message they signed and that was not submitted yet.
- `Spend` carries any 32 bytes the holder picks, as the token's EIP-3009 authorizations do. Use random bytes. Each nonce works once per holder (`SpendNonceAlreadyUsed(owner, nonce)` otherwise, and `isSpendNonceUsed(owner, nonce)` reads it), so a holder can have several signed payments outstanding and they can be paid in any order. A payment that fails leaves its nonce unused.

**Withdrawing a signed payment.** Before it is paid, the holder calls `cancelSpend(nonce)`, or signs a `CancelSpend` message that anyone submits with `cancelSpendBySig(owner, nonce, signature)`. Both mark the nonce as used, emit `SpendCanceled(owner, nonce)` and work while the spender is paused. Other signed payments are not affected.

**Rejections.** A signature submitted after its `deadline` reverts with `SignatureExpired(deadline)`. One that does not match (a field changed, the wrong nonce, another chain or contract, or the wrong signer) reverts with `InvalidSignature(owner)`. A signed payment whose nonce was already paid or cancelled reverts with `SpendNonceAlreadyUsed(owner, nonce)`. Smart accounts sign through ERC-1271.

Signing with ethers v6:

```ts
const domain = {
  name: "LKRCSpender",
  version: "1",
  chainId: (await provider.getNetwork()).chainId,
  verifyingContract: spenderProxy,
};
const types = {
  CreateDelegation: [
    { name: "owner", type: "address" },
    { name: "executor", type: "address" },
    { name: "payee", type: "address" },
    { name: "maxPerSpend", type: "uint256" },
    { name: "periodLimit", type: "uint256" },
    { name: "period", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};
const request = {
  owner: holder.address,
  executor: ethers.ZeroAddress, // any EXECUTOR_ROLE holder
  payee: merchant,
  maxPerSpend: ethers.parseUnits("5000", 18),
  periodLimit: ethers.parseUnits("5000", 18),
  period: 30n * 24n * 3600n,
  validUntil: 0n,
};
const nonce = await spender.nonces(holder.address);
const deadline = BigInt(Math.floor(Date.now() / 1000) + 3600);
const signature = await holder.signTypedData(domain, types, { ...request, nonce, deadline });

// The relayer submits it:
await spender.connect(relayer).createDelegationBySig(request, deadline, signature);
```

A single payment is signed the same way, with a random nonce in place of the counter:

```ts
const spendTypes = {
  Spend: [
    { name: "owner", type: "address" },
    { name: "to", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "paymentRef", type: "bytes32" },
    { name: "submitter", type: "address" },
    { name: "nonce", type: "bytes32" },
    { name: "deadline", type: "uint256" },
  ],
};
const payment = {
  owner: holder.address,
  to: merchant,
  amount: ethers.parseUnits("1500", 18),
  paymentRef: ethers.id("order-1042"),
  submitter: ethers.ZeroAddress, // anyone may submit
  nonce: ethers.hexlify(ethers.randomBytes(32)),
  deadline: BigInt(Math.floor(Date.now() / 1000) + 3600),
};
const paymentSignature = await holder.signTypedData(domain, spendTypes, payment);

await spender.connect(relayer).spendBySig(payment, paymentSignature);
// Or, before it is paid, the holder takes it back:
await spender.connect(holder).cancelSpend(payment.nonce);
```

A delegation by signature gives exactly what the holder signed and no more, but note what the combination allows: with `executor` and `payee` both left as `address(0)`, any `EXECUTOR_ROLE` holder can send the holder's tokens to any whitelisted wallet within the limits. Guard those keys accordingly.

### Pausing

`PAUSER_ROLE` can `pause` the spender, which stops `spend` and `spendBySig`. Creating and revoking delegations, by transaction or by signature, still work while it is paused, so holders can always withdraw permission. Pausing the token also stops every spend, since the transfer itself is refused.

### Roles

| Role | Can do | Suggested holder in production |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke `EXECUTOR_ROLE` and `PAUSER_ROLE`, set the executor limit. One account at a time, handed over in two steps with a delay, as on the token. | Multisig |
| `EXECUTOR_ROLE` | Call `spend` on delegations that leave `executor` unset. Not granted at initialization. | The payments backend's hot keys |
| `PAUSER_ROLE` | `pause` and `unpause` all spends | Operations account that can react quickly |
| `UPGRADER_ROLE` | Upgrade the implementation. It is its own admin: only a holder can grant or revoke it. | The timelock ([`LKRCTimelock`](contracts/LKRCTimelock.sol)), with a multisig as its proposer |

Nobody but the holder can revoke a delegation or change its rules, the admin included. Revoking `EXECUTOR_ROLE` from a key stops it from spending on platform managed delegations; delegations that name an `executor` directly are not affected by roles.

`initialize(token, admin, pauser, upgrader, adminDelay, executorLimit, executorLimitPeriod)` sets the token address (the LKRC proxy), grants the three roles, and sets the admin handover delay and the executor limit. It reverts with `ZeroAddress()` if any of the four addresses is zero.

### Executor limit

`EXECUTOR_ROLE` keys sign payments all day, so they live in a hot backend. The executor limit bounds what they can move if one is stolen: all `EXECUTOR_ROLE` holders together can spend at most `limit` wei per `period` seconds, across every platform managed delegation (one that leaves `executor` unset). A spend above what is left reverts with `ExecutorLimitExceeded(amount, available)`.

- The admin sets it with `setExecutorLimit(limit, period)`, which starts a fresh window and emits `ExecutorLimitUpdated(limit, period)`. `setExecutorLimit(0, 0)` removes the cap.
- `executorLimit()` returns the limit, the period and what is still available now. `spendable(id)` takes it into account.
- Delegations that name their own executor and `spendBySig` are not counted. Those are the holder's own arrangements.
- Windows are back to back, so up to twice the limit can be spent across a window boundary. Size it with that in mind, and for the busiest day you expect, since payments stop when it is reached.

### Reference

Functions:

| Function | Who | What it does |
| --- | --- | --- |
| `createDelegation(executor, payee, maxPerSpend, periodLimit, period, validUntil)` | Holder | Creates a delegation over the caller's tokens and returns its id |
| `createDelegationBySig(request, deadline, signature)` | Anyone | Same, from the holder's signature |
| `revokeDelegation(id)` | Holder | Revokes for good |
| `revokeDelegationBySig(id, owner, deadline, signature)` | Anyone | Same, from the holder's signature |
| `spend(id, owner, to, amount, paymentRef)` | Executor | Pays within the delegation's rules |
| `setExecutorLimit(limit, period)` | `DEFAULT_ADMIN_ROLE` | Caps what `EXECUTOR_ROLE` holders may spend per window |
| `spendBySig(request, signature)` | Anyone, or only `submitter` when the holder named one | Pays one payment the holder signed |
| `cancelSpend(nonce)` | Holder | Withdraws a payment the caller signed, before it is paid |
| `cancelSpendBySig(owner, nonce, signature)` | Anyone | Same, from the holder's signature |
| `invalidateNonce()` | Holder | Voids a delegation message the caller signed and that was not submitted yet |
| `pause()`, `unpause()` | `PAUSER_ROLE` | Stops and restarts spending |
| `upgradeToAndCall(impl, data)` | `UPGRADER_ROLE` | UUPS upgrade |

Views:

| Function | Returns |
| --- | --- |
| `token()` | The LKRC proxy the spender pulls from |
| `getDelegation(id)` | The stored `Delegation`: `owner`, `executor`, `payee`, `validUntil`, `period`, `periodStart`, `revoked`, `maxPerSpend`, `periodLimit`, `spentInPeriod`. The last two window fields are as of the last spend, so use `spendable` for what is available now. Reverts with `DelegationNotFound(id)` for an unknown id. |
| `spendable(id)` | Most one `spend` could move now (see above) |
| `isExecutor(id, account)` | Whether `account` may call `spend` on `id` |
| `isPaymentRefUsed(owner, paymentRef)` | Whether a holder already used a reference, through `spend` or `spendBySig`. Not proof of a payment. |
| `isPaymentRefPaid(owner, paymentRef, to, amount)` | Whether the holder paid exactly `amount` to `to` under the reference |
| `executorLimit()` | The executor limit, its period, and what is available now |
| `nextDelegationId()` | The id the next delegation will get. Every id from 1 below it exists. |
| `isSpendNonceUsed(owner, nonce)` | Whether a signed payment's nonce was paid or cancelled |
| `nonces(owner)` | The holder's next nonce for `CreateDelegation` and `RevokeDelegation` messages |
| `DOMAIN_SEPARATOR()`, `eip712Domain()` | The EIP-712 signing domain |
| `paused()`, `hasRole(role, account)` | Pause state and roles |

Events:

| Event | When |
| --- | --- |
| `DelegationCreated(id, owner, executor, payee, maxPerSpend, periodLimit, period, validUntil)` | A delegation was created, by transaction or signature. `id`, `owner` and `executor` are indexed. |
| `DelegationRevoked(id, owner)` | A delegation was revoked |
| `Spent(id, owner, to, executor, amount, paymentRef)` | `spend` moved tokens. `id`, `owner` and `to` are indexed. |
| `SpentBySig(owner, to, submitter, amount, paymentRef)` | `spendBySig` moved tokens. `owner` and `to` are indexed. |
| `SpendNonceUsed(owner, nonce)` | `spendBySig` paid the payment signed under `nonce`. Both are indexed. |
| `SpendCanceled(owner, nonce)` | The holder withdrew the payment signed under `nonce`. Both are indexed. |
| `NonceInvalidated(owner, nonce)` | `invalidateNonce` used up the holder's counter value `nonce`. `owner` is indexed. |

Plus OpenZeppelin's `Paused`, `Unpaused`, `RoleGranted`, `RoleRevoked`, `Upgraded` and `Initialized`. A backend can rebuild every delegation from `DelegationCreated` and `DelegationRevoked`, and reconcile payments from `Spent` and `SpentBySig`.

Errors: `ZeroAddress()`, `ZeroAmount()`, `InvalidLimits()`, `InvalidExpiry()`, `DelegationNotFound(id)`, `NotDelegationOwner(id, caller)`, `OwnerMismatch(id, expected, actual)`, `NotExecutor(id, caller)`, `DelegationIsRevoked(id)`, `DelegationExpired(id)`, `PayeeNotAllowed(id, to)`, `PerSpendLimitExceeded(id, amount, maxPerSpend)`, `PeriodLimitExceeded(id, amount, available)`, `PaymentRefAlreadyUsed(owner, paymentRef)`, `SignatureExpired(deadline)`, `InvalidSignature(owner)`, `CallerBlacklisted(caller)` and `NotSubmitter(submitter, caller)`, plus OpenZeppelin's (`EnforcedPause`, `AccessControlUnauthorizedAccount`, and the token's own errors passed through from `transferFrom`).

### Deploying the spender

Deploy the token first. Then:

```bash
npm run deploy-spender:local          # dry run, deploys a throwaway token too
npm run deploy-spender:base-sepolia
```

| Variable | Meaning |
| --- | --- |
| `LKRC_SPENDER_TOKEN` | Token to spend. Defaults to the proxy in `deployments/<network>.json`. |
| `LKRC_SPENDER_ADMIN`, `LKRC_SPENDER_PAUSER`, `LKRC_SPENDER_UPGRADER` | Role holders. Each defaults to the deployer. |
| `LKRC_SPENDER_EXECUTOR` | Optional. Gets `EXECUTOR_ROLE` in the same run if the deployer is the admin; otherwise the script prints the `grantRole` call for the admin to make. |

The script prints the spender proxy address (the one holders approve) and writes `deployments/<network>.spender.json`. Like the token script, it refuses to overwrite an existing record unless `LKRC_FORCE_DEPLOY=true`. Verify it with `npx hardhat verify --network baseSepolia <SPENDER_PROXY>`.

To upgrade it, run the upgrade script with `LKRC_UPGRADE_TARGET=spender` (see [Upgrading](#upgrading)).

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
- `LKRC.minterAllowance.test.ts`: `configureMinter`, `incrementMinterAllowance`, `decrementMinterAllowance`, `removeMinter`, and how mints use up each minter's allowance.
- `LKRC.permit.test.ts`: EIP-2612 permits.
- `LKRC.authorization.test.ts`: EIP-3009 transfers, receives and cancels, their time window and nonces, and how pause, blacklist and whitelist apply.
- `LKRC.bytesSignatures.test.ts`: the `bytes signature` forms of `permit` and EIP-3009, with ordinary wallets and with smart accounts whose signatures are 65 and 130 bytes.
- `LKRC.upgrade.test.ts`: `upgradeToAndCall` called directly.
- `LKRC.invariant.test.ts`: seeded random operations checked against a model of the token.
- `LKRCSpender.test.ts`: delegations, spend limits and windows, executors, payment references, pause, and how the token's pause and blacklist apply.
- `LKRCSpender.signatures.test.ts`: delegations, revocations and single payments by signature, together with the token's permit.
- `LKRCSpender.invariant.test.ts`: seeded random operations checked against a model of the spender.
- `deployRoleGuard.test.ts`: the check that stops a Base mainnet deployment with a powerful role on a single key.

Run `npm test -- --coverage` for a coverage report.

## Deploying to Base Sepolia

This is the testnet flow, where one key in `.env` deploys and holds every role. For mainnet, where Safe wallets hold the roles, see [Deploying with Safe accounts](#deploying-with-safe-accounts-mainnet).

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
| `LKRC_ADMIN`, `LKRC_MASTER_MINTER`, `LKRC_PAUSER`, `LKRC_BLACKLISTER`, `LKRC_WHITELISTER`, `LKRC_UPGRADER` | No | Role holders. Each defaults to the deployer, except that `LKRC_UPGRADER` defaults to the timelock from `scripts/deploy-timelock.ts` when one was deployed. |
| `LKRC_ADMIN_DELAY` | No | Seconds between starting an admin handover and accepting it. Defaults to `86400`. |
| `LKRC_TIMELOCK_DELAY`, `LKRC_TIMELOCK_PROPOSERS`, `LKRC_TIMELOCK_EXECUTORS` | No | For `scripts/deploy-timelock.ts`: the upgrade delay in seconds (default `86400`), and comma separated accounts that may propose and execute (default the deployer). |
| `LKRC_SPENDER_ADMIN_DELAY`, `LKRC_SPENDER_EXECUTOR_LIMIT`, `LKRC_SPENDER_EXECUTOR_LIMIT_PERIOD` | No | For the spender: the admin handover delay (default `86400`), the executor limit in whole LKRC (default `0`, no cap) and its window in seconds (default `86400`). |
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

> **Earlier testnet deployments.** A token and a spender were deployed to Base Sepolia from the earlier versioned contracts (`LKRCV2` to `LKRCV4`, `LKRCSpenderV2`), which have since been merged into the single `LKRC` and `LKRCSpender`:
>
> | | Proxy | Built from |
> | --- | --- | --- |
> | Token | [`0x9252216a57496338ef2C4580e0C517F53F82bef0`](https://sepolia.basescan.org/address/0x9252216a57496338ef2C4580e0C517F53F82bef0) | `LKRCV3` |
> | Spender | [`0xF9BDB50E80A00C47D3F4c1E4802EfA099501a5Fe`](https://sepolia.basescan.org/address/0xF9BDB50E80A00C47D3F4c1E4802EfA099501a5Fe) | `LKRCSpenderV2` |
>
> The merged contracts use a different storage layout, so those proxies cannot be upgraded to them. Their records are kept in [`deployments/legacy/`](deployments/legacy) for reference only, and the scripts do not read them. Deploy fresh proxies to test what will go to mainnet.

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

Then deploy the spender (`npm run deploy-spender:base-sepolia`, see [Deploying the spender](#deploying-the-spender)) and, on its BaseScan page:

1. From a whitelisted holder, `approve` the spender proxy on the token.
2. From the holder, `createDelegation` with a whitelisted `payee` and small limits.
3. From the executor, check `spendable(id)`, then `spend` to the payee, and try a second `spend` with the same non-zero `paymentRef` (it should revert with `PaymentRefAlreadyUsed`).
4. From the holder, `revokeDelegation(id)` and confirm `spendable(id)` is 0.

## Upgrading

The same script upgrades either proxy. It upgrades the token by default; set `LKRC_UPGRADE_TARGET=spender` to upgrade the spender instead, which then defaults to the `LKRCSpender` contract and the proxy in `deployments/<network>.spender.json`. `LKRC_PROXY_ADDRESS` overrides the proxy in either case.

1. Change `contracts/LKRC.sol` (or `contracts/LKRCSpender.sol`), or add a new contract that inherits from it. Follow the storage rules below. A new version adds a `reinitializer(2)` function (then 3, and so on) for any state it has to set up, passed as `LKRC_UPGRADE_CALL_FN`.
2. Add tests for the new behaviour and run `npm test`.
3. Run the upgrade:

   ```bash
   npm run upgrade:base-sepolia
   # or, to upgrade to a differently named contract:
   LKRC_UPGRADE_CONTRACT=LKRCNext npm run upgrade:base-sepolia
   # or, to upgrade the spender:
   LKRC_UPGRADE_TARGET=spender npm run upgrade:base-sepolia
   ```

4. Verify the new implementation with the command the script prints.
5. Commit the updated `deployments/` and `.openzeppelin/` files.

The script always checks the new implementation against the deployed one first and stops if the storage layout is incompatible or the contract is not upgrade safe. What happens next depends on the signer:

- **The signer holds `UPGRADER_ROLE`** (the testnet default): the new implementation is deployed and the proxy is upgraded.
- **It does not** (the upgrader is the timelock): only the new implementation is deployed. The script prints the `schedule` call a proposer sends to the timelock, and the `execute` call for after the delay.

To run an initializer in the same transaction as the upgrade, set `LKRC_UPGRADE_CALL_FN` and `LKRC_UPGRADE_CALL_ARGS` (a JSON array). The call is included in both the direct upgrade and the printed `upgradeToAndCall` data.

### Storage rules

- Never remove, reorder or change the type of a field in `LKRCStorage` (or `LKRCSpenderStorage` and the `Delegation` struct for the spender). Only append.
- Put the state of a new feature in its own `@custom:storage-location erc7201:...` struct.
- Initialize new state in a `reinitializer(n)` function, not in a constructor or field initializer.
- Do not remove a parent contract that has storage.

[`contracts/mocks/LKRCV2Mock.sol`](contracts/mocks/LKRCV2Mock.sol) is a small example of a valid next version.

## Going to mainnet

A `base` network (chain id `8453`, `BASE_RPC_URL`, and `CHAIN_ID=8453` if you set `CHAIN_ID`) is configured for when that time comes. The steps for deploying there with Safe wallets as the role holders are in [Deploying with Safe accounts](#deploying-with-safe-accounts-mainnet). Before using it:

- Get the contracts audited.
- Give every role its own account, on the spender as well as the token. Put `DEFAULT_ADMIN_ROLE` and `MASTER_MINTER_ROLE` on multisigs and `UPGRADER_ROLE` on the timelock, with a multisig as its proposer.
- Keep `LKRC_INITIAL_SUPPLY` at 0 and issue through minters with allowances that match the reserves you hold.
- Run static analysis, for example `slither . --filter-paths node_modules`.

### Safe (or other contract) accounts as role holders

Every role, on both contracts, can be held by a contract such as a [Safe](https://safe.global). Role checks use `msg.sender` only, nothing checks `tx.origin` or whether the caller has code, and `initialize` only refuses the zero address. A Safe uses a role by executing a transaction that calls the function, so pass each Safe's address as that role's holder when deploying.

Things to plan for:

- **Roles that act often or fast.** `MINTER_ROLE` and the spender's `EXECUTOR_ROLE` need a signer quorum for every mint or spend when held by a Safe. That is fine for minting, but the executor is normally the payments backend's own hot key (an EOA, or a Safe module that the backend controls), since it has to call `spend` without people signing. Give `PAUSER_ROLE` a Safe with a low threshold so an incident can be stopped quickly.
- **Deploying and upgrading.** The scripts need a plain key to sign, so a throwaway key deploys and the Safes get the roles. See [Deploying with Safe accounts](#deploying-with-safe-accounts-mainnet) for the full steps, including upgrades through the upgrader Safe.
- **Lock-out.** The admin role cannot be lost to a typo: a handover only completes when the new admin accepts it, after the delay. Giving it up for good is still possible, through a handover to the zero address, and then no role can be granted again except by an upgrade. `UPGRADER_ROLE` is its own admin, so if the timelock ever renounces it, the contract can never be upgraded again.
- **A Safe that holds LKRC** (a treasury, or the admin if `LKRC_INITIAL_SUPPLY` is not 0) has to be whitelisted to move it. It can `approve`, and it can sign a `permit` or an EIP-3009 authorization through the `bytes signature` forms, which take ERC-1271 signatures of any length. The `v, r, s` forms fit only an ECDSA signature (`permit`) or a 65 byte one (EIP-3009). The spender's `createDelegationBySig`, `revokeDelegationBySig` and `spendBySig` take ERC-1271 signatures of any length as well, so a multi-signer Safe can sign those, or simply call the spender directly.

## Deploying with Safe accounts (mainnet)

On testnet one private key in `.env` deploys everything and holds every role. In production the roles go to [Safe](https://safe.global) wallets, and the private key does nothing except pay for the deployment.

### How it works

Deploying a contract and controlling it are two separate things:

- **The deployer** is the account that sends the deployment transactions and pays the gas. The scripts sign with `DEPLOYER_PRIVATE_KEY`, so it has to be a plain wallet (an EOA). A Safe cannot run these scripts.
- **The role holders** are the addresses passed to `initialize`. These are what control the token and the spender afterwards, and they can all be Safes.

When every `LKRC_*` and `LKRC_SPENDER_*` role variable is set to a Safe, the deployer receives no role at all. Once the deployment is done, its key cannot mint, pause, upgrade or change anything, so it is safe to throw away. The proxy is created and `initialize` runs in the same transaction, and the implementation contracts cannot be initialized on their own, so nobody can take over the contracts between steps.

**The scripts enforce the most important part of this on Base mainnet.** Every role defaults to the deployer when its variable is empty, so one forgotten variable would leave a single key able to upgrade the contracts or mint. On chain id `8453`, `scripts/deploy.ts` refuses to run unless `LKRC_ADMIN`, `LKRC_MASTER_MINTER` and the upgrader are contracts, and `scripts/deploy-spender.ts` does the same for `LKRC_SPENDER_ADMIN` and the spender's upgrader. Both also refuse unless the upgrader is a timelock with a delay of at least 24 hours and the admin handover delay is at least 24 hours, and the spender script refuses to deploy without an executor limit. `scripts/deploy-timelock.ts` refuses a delay under 24 hours and a proposer that is not a contract. A role left on the deployer, or set to any address without code on Base, stops the script before anything is deployed, with a message that lists each role to fix. So create the Safes on Base before deploying. Since the master minter cannot be the deployer there, leave `LKRC_MINTER` empty and have the master minter Safe call `configureMinter` afterwards. Other networks are not checked.

### 1. Create the Safes

In the [Safe app](https://app.safe.global), on Base, create one Safe per role, each with the signers and threshold that suit it:

| Variable | Role | Suggested Safe |
| --- | --- | --- |
| `LKRC_ADMIN` | Token `DEFAULT_ADMIN_ROLE` | High threshold, for example 3 of 5 |
| `LKRC_MASTER_MINTER` | `MASTER_MINTER_ROLE` | High threshold |
| `LKRC_TIMELOCK_PROPOSERS` | Proposes, cancels and executes upgrades on the timelock, which holds `UPGRADER_ROLE` on both contracts | High threshold (it can be the same Safe as `LKRC_ADMIN`) |
| `LKRC_PAUSER` | Token `PAUSER_ROLE` | Low threshold, so it can act fast in an incident (for example 1 of 3) |
| `LKRC_BLACKLISTER` | `BLACKLISTER_ROLE` | Compliance team |
| `LKRC_WHITELISTER` | `WHITELISTER_ROLE` | Compliance or onboarding team |
| `LKRC_SPENDER_ADMIN` | Spender `DEFAULT_ADMIN_ROLE` | High threshold (it can be the same Safe as `LKRC_ADMIN`) |
| `LKRC_SPENDER_PAUSER` | Spender `PAUSER_ROLE` | Low threshold (it can be the same Safe as `LKRC_PAUSER`) |

`LKRC_SPENDER_EXECUTOR` is the exception. The executor calls `spend` automatically, so it should be the payments backend's own key, not a Safe that needs people to sign. Minters are added after the deployment (step 6).

A Safe exists only on the chain it was created on. Check that each address shows as a Safe on [BaseScan](https://basescan.org) before using it, because a typo cannot be fixed later without the admin Safe.

### 2. Prepare a throwaway deployer

1. Create a new wallet just for the deployment. Do not reuse a key that holds anything else.
2. Send it a little ETH on Base. Deploying the token and the spender costs well under 0.01 ETH at normal Base gas prices.
3. Store its key in Hardhat's encrypted keystore rather than in `.env`:

   ```bash
   npx hardhat keystore set DEPLOYER_PRIVATE_KEY
   npx hardhat keystore set BASE_RPC_URL
   npx hardhat keystore set ETHERSCAN_API_KEY
   ```

   Hardhat asks for the keystore password when a script needs them. Leave `DEPLOYER_PRIVATE_KEY` empty in `.env`.

### 3. Fill in `.env`

```bash
CHAIN_ID=8453

LKRC_INITIAL_SUPPLY=0
LKRC_ADMIN=0x...           # Safe
LKRC_MASTER_MINTER=0x...   # Safe
LKRC_PAUSER=0x...          # Safe
LKRC_BLACKLISTER=0x...     # Safe
LKRC_WHITELISTER=0x...     # Safe
LKRC_UPGRADER=             # leave empty: the timelock deployed in step 4 is used
LKRC_ADMIN_DELAY=86400     # 24 hours

LKRC_TIMELOCK_DELAY=86400        # 24 hours
LKRC_TIMELOCK_PROPOSERS=0x...    # Safe
LKRC_MINTER=               # leave empty: only the master minter Safe can configure minters

LKRC_SPENDER_ADMIN=0x...     # Safe
LKRC_SPENDER_PAUSER=0x...    # Safe
LKRC_SPENDER_UPGRADER=       # leave empty: the same timelock
LKRC_SPENDER_ADMIN_DELAY=86400
LKRC_SPENDER_EXECUTOR_LIMIT=5000000        # whole LKRC per window, sized for your busiest day
LKRC_SPENDER_EXECUTOR_LIMIT_PERIOD=86400
LKRC_SPENDER_EXECUTOR=0x...  # backend key
```

Every role variable must be set, except the two upgraders, which take the timelock. An empty one gives that role to the deployer, which is what you want on testnet and not here. Keep `LKRC_INITIAL_SUPPLY` at 0 and issue through minters.

### 4. Dry run, then deploy

```bash
npx hardhat run scripts/deploy-timelock.ts                 # dry runs on the in-memory network
npx hardhat run scripts/deploy.ts
npx hardhat run scripts/deploy-spender.ts

npx hardhat run scripts/deploy-timelock.ts --network base  # the timelock first
npx hardhat run scripts/deploy.ts --network base           # the token
npx hardhat run scripts/deploy-spender.ts --network base   # the spender, pointed at the new token
```

Read the role table each script prints and check that every address is the Safe you meant before the transaction goes out. The scripts write `deployments/base.timelock.json`, `deployments/base.json` and `deployments/base.spender.json`, and the OpenZeppelin plugin writes `.openzeppelin/base.json`. Commit all three.

Because the deployer is not the spender's admin, the spender script does not grant `EXECUTOR_ROLE` itself. It prints the `grantRole` call for the spender admin Safe to send instead (step 6).

### 5. Verify and check

```bash
npx hardhat verify --network base <TOKEN_PROXY>
npx hardhat verify --network base <SPENDER_PROXY>
```

Then, under "Read as Proxy" on BaseScan, check for both contracts that `hasRole(role, safe)` is true for each role and its Safe, that `hasRole(UPGRADER_ROLE, timelock)` is true, that `defaultAdmin()` is the admin Safe, and that every role is false for the deployer. On the timelock, check that `getMinDelay()` is the delay you set. The role ids are the `..._ROLE` constants on the same page (`DEFAULT_ADMIN_ROLE` is `0x00...00`). Once that checks out, send the deployer's leftover ETH away and discard its key.

### 6. Set up from the Safes

Everything after the deployment is a Safe transaction. In the Safe app, open the Safe that holds the role, go to **Apps → Transaction Builder**, enter the proxy address (the ABI loads automatically once the proxy is verified), pick the function, fill in the arguments, then create, sign and execute the transaction. Several calls can go in one batch.

| Safe | Contract | Call |
| --- | --- | --- |
| Master minter | Token | `configureMinter(minter, allowance)` for each minter. `allowance` is in wei: 1 LKRC is `1000000000000000000`. |
| Whitelister | Token | `addToWhitelistBatch([...])` for the first holders, the minters' first recipients and any treasury |
| Spender admin | Spender | `grantRole(EXECUTOR_ROLE, backendKey)`, as printed by the spender script |

Then run the [smoke test](#6-smoke-test) against mainnet with small amounts.

### Upgrading through the timelock

The upgrade script is run with the same kind of throwaway deployer key. Since that key does not hold `UPGRADER_ROLE`, the script does not upgrade anything itself:

```bash
npx hardhat run scripts/upgrade.ts --network base
# or for the spender:
LKRC_UPGRADE_TARGET=spender npx hardhat run scripts/upgrade.ts --network base
```

1. The script checks the new implementation against the deployed one, deploys it, and prints two calls to the timelock: `schedule` and `execute`, each as a `to` (the timelock) and a `data`. It also prints the `upgradeToAndCall` they wrap and the id to cancel with.
2. Verify the new implementation with the command the script prints, so the Safe's signers can read the code they are approving.
3. In the proposer Safe, open Transaction Builder, turn on **Custom data**, and enter the `to`, a value of `0` and the `data` printed for `schedule`. Signers should check that the `data` names the implementation address they just verified. Then sign and execute. The upgrade is now public and waiting.
4. Announce it, so holders have the delay to review it. If something is wrong, the proposer Safe calls `cancel(id)` on the timelock.
5. After the delay, the same Safe sends the `execute` call the same way. Only then does the proxy change.
6. The script does not update `deployments/base.json` when it cannot upgrade, so after the Safe transaction goes through, set `implementation`, `contract` and `upgradedAt` in the record by hand. Commit it with the updated `.openzeppelin/base.json`.

Pausing, blacklisting and lowering the executor limit are not delayed, so an incident can still be stopped at once. Only the fix that needs new code waits. Changing the timelock's own delay or proposers is itself a proposal that waits out the delay.

## Project layout

```
contracts/LKRC.sol                  Token implementation
contracts/LKRCSpender.sol           Delegated and signed spending of LKRC
contracts/mocks/                    Test-only contracts: upgrade targets (LKRCV2Mock, LKRCBadStorageMock)
                                    and an ERC-1271 smart account (ERC1271WalletMock)
scripts/deploy.ts                   Deploys the token implementation and proxy
scripts/deploy-spender.ts           Deploys the spender behind its own proxy
scripts/deploy-timelock.ts          Deploys the timelock that holds UPGRADER_ROLE
scripts/upgrade.ts                  Validates and performs an upgrade of either proxy
scripts/deployments.ts              Reads and writes the records in deployments/
deployments/                        Deployed addresses per network (<network>.json, <network>.spender.json)
deployments/legacy/                 Records of earlier testnet deployments that cannot be upgraded to the current contracts
.openzeppelin/                      Storage layouts of deployed implementations, used by the upgrade check
test/                               Test suite, with shared fixtures in test/helpers/
hardhat.config.ts                   Compiler, network and verification settings
.github/workflows/ci.yml            CI: build, lint and test on every push to main and every pull request
.env.example                        Sample environment file
docs/                               Background documentation
LKRC-Lightpaper.md                  Project lightpaper
```

## Documentation

- [Documentation Index](docs/index.md)
- [Getting Started Guide](docs/getting-started.md)
- [Architecture: Contract Components](docs/architecture/contract-components.md)
- [Operations: Token Lifecycle](docs/operations/token-lifecycle.md)
- [Compliance: Security Controls](docs/compliance/security-controls.md)
- [Reference: API](docs/reference/api.md) and [Errors](docs/reference/errors.md)
- [Integration: Exchanges and dApps](docs/integration/exchanges.md)
- [Governance: Roles](docs/governance/roles.md) and [Processes](docs/governance/processes.md)
- [Security: Audit Checklist](docs/security/audit-checklist.md)

### Persona-Specific Use Cases

- [Stablecoin Issuer Journey](docs/use-cases/stablecoin-issuer.md)
- [Bank Integration Playbook](docs/use-cases/bank-integration.md)
- [Enterprise Treasury Runbook](docs/use-cases/enterprise-treasury.md)
