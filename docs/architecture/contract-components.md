# Contract Components

LKRC is made of two contracts, each deployed behind its own ERC1967 proxy and upgraded through UUPS:

- **`LKRC`** is the token: an ERC20 with capped, role based minting, a pause, a blacklist, a transfer whitelist, and approvals and payments by signature.
- **`LKRCSpender`** lets a holder delegate rate limited spending of their LKRC to an executor, or sign a single payment for anyone to submit.

The proxy address is the address users and integrations use. The implementation behind it can be replaced by `UPGRADER_ROLE`, which the timelock (`LKRCTimelock`) holds, so every upgrade waits out its delay, and all state stays in the proxy.

## Inheritance

```mermaid
graph TD
    LKRC[LKRC]
    LKRC --> Initializable
    LKRC --> ERC20Upgradeable
    LKRC --> ERC20PermitUpgradeable
    LKRC --> PausableUpgradeable
    LKRC --> AccessControlDefaultAdminRulesUpgradeable
    LKRC --> UUPSUpgradeable

    Spender[LKRCSpender]
    Spender --> I2[Initializable]
    Spender --> A2[AccessControlDefaultAdminRulesUpgradeable]
    Spender --> P2[PausableUpgradeable]
    Spender --> EIP712Upgradeable
    Spender --> NoncesUpgradeable
    Spender --> U2[UUPSUpgradeable]
```

| Base contract | What it provides |
| --- | --- |
| `ERC20Upgradeable` | Balances, allowances, `Transfer` and `Approval` events |
| `ERC20PermitUpgradeable` | EIP-2612 `permit`, the EIP-712 domain and permit nonces |
| `PausableUpgradeable` | `paused()` and the `whenNotPaused` check |
| `AccessControlDefaultAdminRulesUpgradeable` | Roles, `grantRole`, `revokeRole`, `renounceRole`, and a single admin that is handed over in two steps with a delay |
| `UUPSUpgradeable` | `upgradeToAndCall`, authorised by `_authorizeUpgrade` |
| `EIP712Upgradeable`, `NoncesUpgradeable` | The spender's signing domain and per-holder nonce |

Neither contract uses `Ownable` or `ReentrancyGuard`. The token makes no external calls during a transfer. The spender updates its state before it calls the token.

## How the parts fit together

```mermaid
graph LR
    Holder[Token holder]
    Executor[Executor / payments backend]
    Relayer[Relayer]
    Minter[Minter]
    Compliance[Blacklister and whitelister]
    Admin[Admin multisig]
    Timelock[LKRCTimelock]
    Token[LKRC proxy]
    Spender[LKRCSpender proxy]

    Minter -->|mint, burn| Token
    Compliance -->|blacklist, whitelist, destroyBlackFunds| Token
    Admin -->|roles, whitelist switch| Token
    Admin -->|roles, executor limit| Spender
    Admin -->|proposes upgrades| Timelock
    Timelock -->|upgrades after delay| Token
    Timelock -->|upgrades after delay| Spender
    Holder -->|transfer, approve| Token
    Holder -->|createDelegation, revokeDelegation| Spender
    Relayer -->|permit, EIP-3009, signed delegations and payments| Token
    Relayer --> Spender
    Executor -->|spend| Spender
    Spender -->|transferFrom| Token
```

## Storage

Every state variable, including the ones inherited from OpenZeppelin, lives in an ERC-7201 namespace, so a new implementation can add variables without colliding with existing ones.

| Namespace | Contents |
| --- | --- |
| `lkrc.storage.LKRC` | Blacklist, whitelist, the whitelist switch, minter allowances, used EIP-3009 nonces |
| `lkrc.storage.LKRCSpender` | Token address, next delegation id, delegations, used payment references |
| `openzeppelin.storage.*` | ERC20 balances and allowances, roles, pause state, EIP-712 name and version, nonces, initializer state |

New variables are appended to the end of a storage struct and never reordered. `scripts/upgrade.ts` checks the layout of a new implementation against the deployed one before upgrading.

## Token: the transfer rule

Every movement of tokens passes through one internal function, `_update`. It applies these checks:

| Movement | Pause | Blacklist | Whitelist (while on) |
| --- | --- | --- | --- |
| Transfer (`transfer`, `transferFrom`, EIP-3009) | Blocked while paused | Sender, recipient and caller must not be listed | Sender and recipient must be listed |
| Mint | Blocked while paused | Recipient must not be listed | Recipient must be listed (checked in `mint`) |
| Burn, `destroyBlackFunds` | Not checked | Not checked | Not checked |
| Initial supply in `initialize` | Not paused yet | Recipient must not be listed | Not checked |

The caller is the spender in `transferFrom` and the submitter of an EIP-3009 authorization. `approve` and `permit` are refused when the owner or the spender is blacklisted, and stay available while paused.

## Token: minting

Minting follows the model USDC uses. `MASTER_MINTER_ROLE` calls `configureMinter(minter, allowance)` to make an address a minter and set how much it may mint. Each `mint` reduces the caller's allowance. `burn` destroys the caller's own balance and does not restore allowance. Losing `MINTER_ROLE` by any route clears the allowance.

## Token: signatures

| Standard | Functions | Nonce | Signature types |
| --- | --- | --- | --- |
| EIP-2612 | `permit` | Sequential, `nonces(owner)` | ECDSA with `v, r, s`. ECDSA or ERC-1271 of any length with `bytes signature` |
| EIP-3009 | `transferWithAuthorization`, `receiveWithAuthorization`, `cancelAuthorization` | Random 32 bytes chosen by the holder | ECDSA, or ERC-1271 with a 65 byte signature, with `v, r, s`. ECDSA or ERC-1271 of any length with `bytes signature` |

The EIP-712 domain is `name = "LKRC Token"`, `version = "1"`, the chain id and the proxy address.

## Spender: delegations and signed payments

A holder approves the spender proxy on the token, then creates a delegation naming who may trigger spends, where funds may go and how much may move per call and per period. The executor calls `spend(id, owner, to, amount, paymentRef)` and the spender moves tokens straight from the holder to the recipient with `transferFrom`. The spender never holds tokens.

The holder can also create or revoke a delegation, or authorise one payment, by signing an EIP-712 message that anyone may submit. The spender's domain is `name = "LKRCSpender"`, `version = "1"`, the chain id and the spender proxy address. Delegation messages use one sequential nonce per holder, which `invalidateNonce` can use up. A signed payment uses a random 32 byte nonce the holder picks, as EIP-3009 does, so payments can be outstanding together and be paid in any order, and each can be withdrawn with `cancelSpend` or `cancelSpendBySig`.

The token's rules still apply to every spend: its pause, its blacklist (holder, recipient and the spender contract) and its whitelist (holder and recipient).

## Roles

| Contract | Role | Purpose |
| --- | --- | --- |
| Both | `DEFAULT_ADMIN_ROLE` | Grants and revokes roles other than `UPGRADER_ROLE`. On the token it also switches the whitelist on and off, and on the spender it sets the executor limit. |
| Both | `PAUSER_ROLE` | Pauses and unpauses |
| Both | `UPGRADER_ROLE` | Replaces the implementation. Its own admin, held by the timelock. |
| Token | `MASTER_MINTER_ROLE` | Manages minters and their allowances. Admin of `MINTER_ROLE`. |
| Token | `MINTER_ROLE` | Mints up to its allowance, burns its own balance |
| Token | `BLACKLISTER_ROLE` | Manages the blacklist, destroys blacklisted funds |
| Token | `WHITELISTER_ROLE` | Manages the transfer whitelist |
| Spender | `EXECUTOR_ROLE` | Spends on delegations that leave `executor` unset |

See [Governance Roles](../governance/roles.md) for who should hold each one.

## Events

Token events:

| Event | Emitted when |
| --- | --- |
| `Transfer(from, to, value)` | Tokens move. A mint has `from == address(0)`, a burn has `to == address(0)`. |
| `Approval(owner, spender, value)` | An allowance is set by `approve` or `permit` |
| `MinterConfigured(minter, minterAllowedAmount)` | The master minter adds a minter or sets its allowance |
| `MinterAllowanceIncremented(minter, increment, newAllowance)`, `MinterAllowanceDecremented(minter, decrement, newAllowance)` | The master minter raises or lowers a minter's allowance |
| `MinterRemoved(oldMinter)` | A minter loses `MINTER_ROLE` |
| `AddedToBlacklist(account)`, `RemovedFromBlacklist(account)` | The blacklist changes |
| `DestroyedBlackFunds(blackListedUser, balance)` | A blacklisted balance is burned |
| `AddedToWhitelist(account)`, `RemovedFromWhitelist(account)` | The whitelist changes |
| `WhitelistEnabledUpdated(enabled)` | The admin switches the whitelist on or off |
| `AuthorizationUsed(authorizer, nonce)` | An EIP-3009 authorization is used |
| `AuthorizationCanceled(authorizer, nonce)` | An EIP-3009 authorization is cancelled |

Spender events:

| Event | Emitted when |
| --- | --- |
| `DelegationCreated(id, owner, executor, payee, maxPerSpend, periodLimit, period, validUntil)` | A delegation is created |
| `DelegationRevoked(id, owner)` | A delegation is revoked |
| `Spent(id, owner, to, executor, amount, paymentRef)` | `spend` moves tokens |
| `SpentBySig(owner, to, submitter, amount, paymentRef)` | `spendBySig` moves tokens |
| `SpendNonceUsed(owner, nonce)` | `spendBySig` pays the payment signed under `nonce` |
| `SpendCanceled(owner, nonce)` | The holder withdraws a signed payment |
| `NonceInvalidated(owner, nonce)` | `invalidateNonce` uses up a holder's counter value |

Both contracts also emit OpenZeppelin's `Paused`, `Unpaused`, `RoleGranted`, `RoleRevoked`, `Upgraded` and `Initialized`.

## Design notes

- **One choke point.** All transfer rules live in `_update`, so no token movement can skip them.
- **Errors are custom errors,** not revert strings. See the [Error Reference](../reference/errors.md).
- **The whitelist starts on and empty.** Nothing can be transferred or minted until accounts are whitelisted, or until the admin switches the whitelist off.
- **Upgrades are powerful.** A new implementation can change any rule, so `UPGRADER_ROLE` sits on a timelock that only a multisig can propose to, and the admin cannot grant that role.
- **Delegations are immutable.** To change a delegation's rules, the holder revokes it and creates a new one.
