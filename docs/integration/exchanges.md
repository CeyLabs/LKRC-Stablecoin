# Exchange and dApp Integration Guide

How to integrate LKRC into an exchange, a wallet or an application. LKRC is a standard ERC20 with four rules an integration must handle: a transfer whitelist, a blacklist, a pause, and custom errors in place of revert strings.

## Integration checklist

- [ ] Use the proxy address as the token address. Never the implementation address.
- [ ] Have every address that will hold LKRC whitelisted: deposit addresses, hot wallets and cold wallets.
- [ ] Check `paused()`, `isBlacklisted` and `isWhitelisted` before sending.
- [ ] Decode custom errors from the ABI.
- [ ] Monitor `Paused`, `Unpaused`, blacklist, whitelist and `Upgraded` events.
- [ ] Test the full flow on Base Sepolia first.

## Contract details

| | |
| --- | --- |
| Name | `LKRC Token` |
| Symbol | `LKRC` |
| Decimals | `18` |
| Network | Base |
| Address | The proxy address published in `deployments/base.json` once the token is deployed to mainnet |
| Standards | ERC20, EIP-2612 (`permit`), EIP-3009 (transfer authorizations) |

The token is an upgradeable proxy. Its address stays the same across upgrades.

## The whitelist comes first

While the whitelist is on, a transfer succeeds only when both the sender and the recipient are whitelisted. A transfer to an address that is not listed reverts with `AccountNotWhitelisted(address)`. Nothing is lost, but the transfer does not happen.

For an exchange this means:

- Every deposit address you issue must be whitelisted before a user can send LKRC to it. Agree a process with the issuer for whitelisting addresses in bulk.
- A withdrawal to an address that is not whitelisted will revert. Check `isWhitelisted(destination)` before accepting a withdrawal request.
- Internal sweeps between your own wallets need both ends whitelisted.

```javascript
const whitelistOn = await token.isWhitelistEnabled();
if (whitelistOn && !(await token.isWhitelisted(destination))) {
  throw new Error("Destination is not approved to receive LKRC");
}
```

A spender in `transferFrom` does not need to be whitelisted, only the two accounts the tokens move between.

## Basic operations

```javascript
import { ethers } from "ethers";

const token = new ethers.Contract(TOKEN_PROXY, LKRC_ABI, signer);

const balance = await token.balanceOf(account);
await token.transfer(recipient, ethers.parseUnits("100", 18));
await token.approve(spender, ethers.parseUnits("100", 18));
await token.transferFrom(owner, recipient, ethers.parseUnits("100", 18));
```

## Pre-flight check

Run this before any transfer to turn a revert into a clear message.

```javascript
async function canTransfer(token, from, to, amount, caller = from) {
  if (await token.paused()) return { ok: false, reason: "Token is paused" };

  for (const account of new Set([from, to, caller])) {
    if (await token.isBlacklisted(account)) return { ok: false, reason: `${account} is blacklisted` };
  }
  if (await token.isWhitelistEnabled()) {
    for (const account of [from, to]) {
      if (!(await token.isWhitelisted(account))) return { ok: false, reason: `${account} is not whitelisted` };
    }
  }
  if ((await token.balanceOf(from)) < amount) return { ok: false, reason: "Insufficient balance" };
  return { ok: true };
}
```

State can change between the check and the transaction, so still handle a revert.

## Processing deposits

Listen for `Transfer` events to your deposit addresses and credit after your chosen number of confirmations.

```javascript
token.on("Transfer", async (from, to, value, event) => {
  if (!isDepositAddress(to)) return;
  await queueDeposit({ txHash: event.log.transactionHash, to, value, block: event.log.blockNumber });
});
```

- A mint appears as a `Transfer` from the zero address.
- Wait for finality appropriate to Base before crediting large deposits.
- A deposit can only arrive at a whitelisted address, so an unlisted deposit address will simply never receive funds.

## Processing withdrawals

```javascript
async function withdraw(token, hotWallet, destination, amount) {
  const check = await canTransfer(token, hotWallet.address, destination, amount);
  if (!check.ok) throw new Error(check.reason);

  const tx = await token.connect(hotWallet).transfer(destination, amount);
  return tx.wait();
}
```

Reject a withdrawal request up front when the destination is blacklisted or not whitelisted, so the user is not left with a failed transaction.

## Handling errors

Reverts are custom errors. With ethers v6 the decoded error is on `error.revert`.

```javascript
try {
  await token.transfer(to, amount);
} catch (error) {
  switch (error.revert?.name) {
    case "EnforcedPause":
      return retryLater();
    case "AccountBlacklisted":
    case "AccountNotWhitelisted":
      return rejectPermanently(error.revert.args[0]);
    case "ERC20InsufficientBalance":
      return alertTreasury();
    default:
      throw error;
  }
}
```

See the [Error Reference](../reference/errors.md) for every error.

## Monitoring

| Event | Why it matters | What to do |
| --- | --- | --- |
| `Paused`, `Unpaused` | All transfers stop or resume | Suspend or resume deposits and withdrawals |
| `AddedToBlacklist(account)`, `RemovedFromBlacklist(account)` | An account can no longer transact | If it is one of your addresses or a user's withdrawal address, freeze the related activity |
| `DestroyedBlackFunds(account, balance)` | A balance was burned | Reconcile if the account is yours |
| `AddedToWhitelist(account)`, `RemovedFromWhitelist(account)` | An account can or cannot hold transfers | Keep your list of usable addresses in step |
| `WhitelistEnabledUpdated(enabled)` | The whitelist rule was switched on or off | Update pre-flight checks |
| `Upgraded(implementation)` | The token's logic changed | Review the new implementation before resuming automated flows |

```javascript
token.on("Paused", () => suspendLkrc());
token.on("Unpaused", () => resumeLkrc());
token.on("AddedToBlacklist", (account) => handleBlacklisted(account));
token.on("RemovedFromWhitelist", (account) => handleUnlisted(account));
token.on("Upgraded", (implementation) => alertSecurityTeam(implementation));
```

To catch up after downtime, query past events with `token.queryFilter(token.filters.Paused(), fromBlock, toBlock)` and read the current state directly (`paused()`, `isWhitelistEnabled()`).

## Gasless flows

LKRC supports two ways for a holder to act without holding gas. Both need a relayer to submit the signed message, and both follow the same transfer rules.

- **`permit`** (EIP-2612): the holder signs an approval. The `v, r, s` form takes ECDSA signatures only. The `bytes signature` form also takes a smart account's ERC-1271 signature of any length.
- **`transferWithAuthorization` and `receiveWithAuthorization`** (EIP-3009): the holder signs one transfer with a random nonce and a validity window. A contract that pulls a payment should use `receiveWithAuthorization`, which only the payee can submit. Each has a `bytes signature` form for smart accounts whose signatures are longer than 65 bytes. An EOA that has delegated to code under EIP-7702 counts as an account with code in every function that takes `bytes`, and in the `v, r, s` EIP-3009 functions: its signature is then checked by that code through ERC-1271, not against its own key. Only the `v, r, s` `permit` still checks the key directly. Since both forms share a name, select one by its full signature.

The signing domain is name `LKRC Token`, version `1`, the chain id and the token proxy address. See the [API Reference](../reference/api.md) for the type strings.

## Recurring and delegated payments

Applications that charge a user repeatedly can use [LKRCSpender](../reference/api.md#lkrcspender). The holder approves the spender proxy, creates a delegation with limits, and the application's executor calls `spend`. For a single payment the holder can sign a `Spend` message for a relayer to submit.

Points to get right:

- Take the delegation id from the `DelegationCreated` event of a final transaction.
- Pass the holder from your own records as `owner` in `spend`. The call reverts if the id belongs to someone else.
- Use a unique `paymentRef` per invoice, so a retried request cannot charge twice.
- Call `spendable(id)` before charging.

## Security practices

- Keep hot wallet balances low and sweep to cold storage. Both must be whitelisted.
- Require more than one approval for large withdrawals.
- Rate limit withdrawals per user and in total.
- Never approve an unlimited allowance to a contract you do not control.
- Pin the proxy address in configuration, and verify it against the published deployment record.

## Testing checklist

- [ ] Transfer between two whitelisted addresses succeeds.
- [ ] Transfer to an address that is not whitelisted reverts with `AccountNotWhitelisted`, and your system reports it clearly.
- [ ] Transfer involving a blacklisted address reverts with `AccountBlacklisted`.
- [ ] Transfers revert with `EnforcedPause` while paused, and resume after unpause.
- [ ] Deposits are credited once, including after a restart and an event replay.
- [ ] Your monitoring reacts to `Paused`, blacklist, whitelist and `Upgraded` events.

## Resources

- [API Reference](../reference/api.md)
- [Error Reference](../reference/errors.md)
- [Security Controls](../compliance/security-controls.md)
- [README](../../README.md)
