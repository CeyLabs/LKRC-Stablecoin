# Token Lifecycle Operations

How operators manage supply, access to the token and incidents. Each procedure names the role that performs it. All calls go to the token proxy unless stated otherwise, and amounts are in wei (`1 LKRC = 10 ** 18`).

## Setting up a minter

Role: `MASTER_MINTER_ROLE`.

1. Decide the amount the minter may mint before it needs a new allowance.
2. Call `configureMinter(minter, allowance)`. This grants `MINTER_ROLE` and sets the allowance.
3. Confirm with `isMinter(minter)` and `minterAllowance(minter)`.

```javascript
await token.connect(masterMinter).configureMinter(minter, ethers.parseUnits("1000000", 18));
```

`configureMinter` replaces the allowance, it does not add to it, so use it to set up a minter. To top up an existing minter, call `incrementMinterAllowance(minter, amount)`. To lower an allowance, call `decrementMinterAllowance(minter, amount)`, which stops at zero. Lowering with `configureMinter` can be front-run: a minter that mints just before it lands can mint the old allowance and then the new one. To stop a minter that is not trusted, call `removeMinter(minter)` or blacklist it.

## Minting

Role: `MINTER_ROLE`.

1. Confirm the fiat deposit off-chain.
2. Make sure the recipient is whitelisted (`isWhitelisted`) and not blacklisted (`isBlacklisted`).
3. Call `mint(to, amount)`.
4. Check the `Transfer` event from the zero address, and record the mint against reserves.

```javascript
await token.connect(minter).mint(recipient, ethers.parseUnits("1000", 18));
```

A mint reverts when the amount exceeds the minter's allowance, when the whitelist is on and the recipient is not listed, when the recipient or the minter is blacklisted, or while the token is paused.

## Burning

Role: `MINTER_ROLE`.

1. Receive the tokens to be redeemed in the minter's own account.
2. Call `burn(amount)`. It burns from the caller's balance only.
3. Release the fiat and record the burn against reserves.

```javascript
await token.connect(minter).burn(ethers.parseUnits("500", 18));
```

Burning does not restore minter allowance.

## Mint and burn sequence

```mermaid
sequenceDiagram
    participant Client
    participant Minter
    participant Token as LKRC
    participant Ledger as Reserve ledger

    Client->>Minter: Fiat deposit
    Minter->>Token: mint(client, amount)
    Token-->>Client: Transfer(0x0, client, amount)
    Minter->>Ledger: Record mint

    Client->>Minter: transfer(minter, amount) to redeem
    Minter->>Token: burn(amount)
    Token-->>Minter: Transfer(minter, 0x0, amount)
    Minter->>Ledger: Record burn, release fiat
```

## Removing a minter

Role: `MASTER_MINTER_ROLE`.

Call `removeMinter(minter)`. It revokes the role and clears the allowance. Do this whenever a minter key is retired or suspected to be compromised.

## Whitelist management

Role: `WHITELISTER_ROLE`.

- `addToWhitelist(account)` and `removeFromWhitelist(account)` change one account.
- `addToWhitelistBatch(accounts)` and `removeFromWhitelistBatch(accounts)` change many, skipping accounts already in the requested state.

An account must be whitelisted before it can receive a mint or a transfer. Removing an account stops it from sending, which freezes its balance where it is.

`DEFAULT_ADMIN_ROLE` can switch the whole rule off and on with `setWhitelistEnabled(bool)`. The list is kept while it is off.

## Blacklist management

Role: `BLACKLISTER_ROLE`.

- `addToBlacklist(account)` and `removeFromBlacklist(account)` change one account.
- `addToBlacklistBatch(accounts)` and `removeFromBlacklistBatch(accounts)` change many. Use the batch call when one party controls several accounts, so they are frozen together.
- `destroyBlackFunds(account)` burns the whole balance of a blacklisted account. Record the amount from the `DestroyedBlackFunds` event against reserves.

Blacklist first and notify the account holder afterwards. Blacklisting does not remove roles. A blacklisted minter cannot mint, but keeps its role and allowance, so also call `removeMinter`.

## Emergency pause

Role: `PAUSER_ROLE`.

- `pause()` on the token stops transfers and mints. Burns, approvals, role changes and list changes still work.
- `pause()` on the spender stops `spend` and `spendBySig` only. Holders can still create and revoke delegations.
- `unpause()` resumes.

`destroyBlackFunds` works while the token is paused, so in an incident you can pause first and destroy funds afterwards without reopening transfers.

## Incident runbook

| Situation | Action | Role |
| --- | --- | --- |
| A holder's account is compromised or sanctioned | `addToBlacklist(account)` | Blacklister |
| A minter key is compromised | `removeMinter(minter)` | Master minter |
| The executor key is compromised | `pause()` on the spender, then `revokeRole(EXECUTOR_ROLE, key)` | Spender pauser, spender admin |
| A bug or exploit in progress | `pause()` on the token and the spender | Pausers |
| A role holder's key is compromised | `revokeRole(role, account)` and grant to a new address | Admin |

## Role changes

Role: `DEFAULT_ADMIN_ROLE` (and `MASTER_MINTER_ROLE` for minters).

To move a role, call `grantRole(role, newAccount)` and then `revokeRole(role, oldAccount)`. A role can have several holders, so skipping the revoke leaves the old account with the power.

To move `DEFAULT_ADMIN_ROLE`, the admin calls `beginDefaultAdminTransfer(newAdmin)`. After the delay (`defaultAdminDelay()`), the new admin calls `acceptDefaultAdminTransfer()`. Until then the admin can call `cancelDefaultAdminTransfer()`. `grantRole` does not work for this role.

## Upgrades

Role: `UPGRADER_ROLE`, held by the timelock.

Run `scripts/upgrade.ts`. It checks the new implementation's storage layout against the deployed one. If the signer holds `UPGRADER_ROLE` (a testnet) it upgrades. Otherwise it deploys the implementation and prints the `schedule` call the multisig sends to the timelock and the `execute` call for after the delay. The multisig can cancel a scheduled upgrade until it is executed.

## Gas

- Batch list functions cost less per account than separate calls, because the transaction overhead is paid once.
- Very large batches can exceed the block gas limit. Split long lists across several transactions.
- Measure current costs with `eth_estimateGas` against the deployed contracts before budgeting.

## Operational tips

- Reconcile `totalSupply()` with reserves after every mint, burn and `destroyBlackFunds`.
- Keep minter allowances close to expected volume, so a compromised minter key is bounded.
- Monitor `MinterConfigured`, `MinterAllowanceIncremented`, `MinterAllowanceDecremented`, `MinterRemoved`, `RoleGranted`, `RoleRevoked`, `Paused`, `Unpaused`, `WhitelistEnabledUpdated` and `Upgraded`.
- Record the transaction hash of every privileged action alongside the approval that authorised it.
