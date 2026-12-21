# Stablecoin Issuer Journey

This persona covers the day-to-day experience of the entity that governs reserves, initiates issuance, and enforces compliance controls for the LKRC stablecoin.

## Onboarding

1. **Reserve attestation.** Provide off-chain documentation to the governance council (internal compliance team) to satisfy reserve backing requirements.
2. **Deployment and role assignment.** Deploy the token proxy with `scripts/deploy.ts`, which calls `initialize` with the address for each role. Give `DEFAULT_ADMIN_ROLE`, `UPGRADER_ROLE` and `MASTER_MINTER_ROLE` to the governance multisig, and leave the initial supply at 0.
3. **Minter setup.** The master minter calls `configureMinter(minter, allowance)` for each issuing account, with an allowance matching its expected volume.
4. **Whitelist setup.** The whitelister adds the first holders, the minters' recipients and any treasury account, since nothing can be minted or transferred to an address that is not listed.
5. **Operational policy.** Publish the minting, burning, blacklist and pause policies, so each role holder knows when to act. Document who holds `PAUSER_ROLE` and how to reach them at any hour.

```mermaid
sequenceDiagram
    participant Issuer
    participant Multisig as Governance Multisig
    participant LKRC as LKRC Proxy
    Issuer->>Multisig: Submit reserve certification
    Issuer->>LKRC: Deploy proxy, initialize(roles)
    LKRC-->>Multisig: Admin, upgrader and master minter roles
    Multisig->>LKRC: configureMinter(minter, allowance)
    Issuer->>LKRC: addToWhitelistBatch(first holders)
    Multisig->>Issuer: Share mint, pause and blacklist policy
```

## Daily Operations

- **Issuance.** Treasury confirms a fiat deposit, checks that the destination is whitelisted and not blacklisted, and the minter calls `mint(to, amount)`. Each mint reduces the minter's allowance, which the master minter tops up with `configureMinter` as policy allows.
- **Redemption.** The client sends tokens to the minter's account. The minter calls `burn(amount)` and treasury releases the fiat. Off-chain accounting reconciles `totalSupply()` with reserves.
- **Onboarding holders.** Compliance approves a new customer and the whitelister adds their address with `addToWhitelist`.
- **Incident watch.** Compliance tracks suspicious addresses and instructs the blacklister to use `addToBlacklist` and `removeFromBlacklist`.

```mermaid
sequenceDiagram
    participant Client
    participant Treasury
    participant Minter
    participant LKRC as LKRC Proxy
    Client->>Treasury: Fiat deposit
    Treasury->>Minter: Approve issuance
    Minter->>LKRC: mint(client, amount)
    LKRC-->>Client: LKRC delivered
    Client->>Minter: transfer(minter, amount) to redeem
    Minter->>LKRC: burn(amount)
    Treasury->>Client: Fiat released
```

### State of Issuance Pipeline

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> PendingMint: Deposit confirmed
    PendingMint --> MintAuthorized: Recipient whitelisted, allowance available
    MintAuthorized --> Issued: mint() executed
    Issued --> PendingBurn: Tokens returned for redemption
    PendingBurn --> BurnAuthorized: Reserves released
    BurnAuthorized --> Idle: burn() executed
```

## Edge Cases & Appeals

- **Emergency halt.** When reserves become uncertain or an exploit is suspected, the pauser calls `pause()` to block all transfers and mints. Burns, including `destroyBlackFunds`, still work. Operations resume with `unpause()` once the cause is resolved.
- **Compromised minter.** The master minter calls `removeMinter(minter)`, which revokes the role and clears the allowance. Exposure is limited to the allowance the minter had left.
- **Blacklist appeal.** A customer may appeal their blacklist status. Compliance reviews the documentation and, if satisfied, the blacklister calls `removeFromBlacklist(customer)`.
- **Destroyed funds reconciliation.** If a regulator orders confiscation, the blacklister calls `destroyBlackFunds(account)` on the blacklisted account and records the burned amount in the financial ledger. This works while the token is paused.

```mermaid
sequenceDiagram
    participant Customer
    participant Compliance
    participant Blacklister
    participant LKRC as LKRC Proxy
    Customer->>Compliance: Submit blacklist appeal package
    Compliance->>Blacklister: Recommend removal with evidence
    Blacklister->>LKRC: removeFromBlacklist(customer)
    LKRC-->>Customer: Transfers re-enabled
    Compliance-->>Customer: Decision recorded
```

**Governance notes:** Record the transaction hash of every privileged action alongside the decision that authorised it. See [Governance Roles](../governance/roles.md) for who holds each role and [Token Lifecycle Operations](../operations/token-lifecycle.md) for the step-by-step procedures.
