# Enterprise Treasury Runbook

Corporate treasurers hold LKRC for liquidity management, on-chain payments, and hedging. This document outlines how enterprises adopt the stablecoin, manage routine transactions, and respond to exceptional scenarios.

## Onboarding Path

1. **Risk assessment** – Treasury risk committee reviews LKRC governance materials, focusing on access controls such as [`pause`](../reference/api.md) and blacklist authority ([`addToBlacklist`](../reference/api.md)).
2. **Wallet governance** – Security team configures multisig wallets and sets transaction policies aligned with the company’s segregation-of-duties requirements.
3. **Custody integration** – Enterprises connect custodial or self-hosted wallet infrastructure to monitoring tools that watch for events emitted by [`transfer`](../reference/api.md), [`pause`](../reference/api.md), and blacklist updates.
4. **Playbook alignment** – Treasury documents workflows for mint/redemption requests with banking partners, referencing issuer procedures for [`mint`](../reference/api.md) and [`burn`](../reference/api.md).

```mermaid
sequenceDiagram
    participant Enterprise
    participant SecurityTeam as Security Team
    participant Bank
    participant Issuer
    Enterprise->>SecurityTeam: Request wallet governance review
    SecurityTeam->>Enterprise: Deploy multisig wallet & key ceremony
    Enterprise->>Bank: Register wallet for issuance/redemption
    Bank->>Issuer: Validate corporate KYC package
    Issuer-->>Enterprise: Confirm onboarding & share mint/burn flow
```

## Daily Treasury Operations

- **Working capital funding** – Treasury requests LKRC from the bank when expected disbursements exceed fiat limits. Bank coordinates with issuer to call [`mint`](../reference/api.md); enterprise records the transaction hash in its ERP.
- **Supplier payments** – Operations send LKRC to vendors via [`transfer`](../reference/api.md), ensuring automated compliance scripts check [`isBlacklisted`](../reference/api.md) before initiating.
- **Liquidity adjustments** – When reducing exposure, treasury redeems tokens with banking partners that execute [`burn`](../reference/api.md). The enterprise reconciles fiat receipts against on-chain events.

```mermaid
sequenceDiagram
    participant Treasury
    participant ERP
    participant ComplianceBot as Compliance Bot
    participant LKRC as LKRC Contract
    Treasury->>ERP: Create payment batch
    ERP->>ComplianceBot: Run blacklist screening
    ComplianceBot->>LKRC: isBlacklisted(payee)
    LKRC-->>ComplianceBot: Status response
    ComplianceBot-->>Treasury: Approve payment
    Treasury->>LKRC: transfer(payee, amount)
    LKRC-->>Treasury: Emit Transfer event
```

### Treasury Liquidity States

```mermaid
stateDiagram-v2
    [*] --> FiatHeavy
    FiatHeavy --> Balanced: mint() executed to cover on-chain payouts
    Balanced --> TokenHeavy: Suppliers paid in fiat, LKRC balance accumulates
    TokenHeavy --> Balanced: burn() completes redemption
    Balanced --> FiatHeavy: Large fiat inflow reduces need for LKRC
```

## Edge Cases & Mitigations

- **Paused transfers** – If the issuer activates [`pause`](../reference/api.md), treasury halts on-chain payments and shifts to fiat rails. Governance liaisons monitor issuer announcements for [`unpause`](../reference/api.md) signals before resuming.
- **Blacklist false positive** – Should the enterprise wallet be blacklisted, compliance opens a ticket with issuer governance. After evidence review, governance removes the address using [`removeFromBlacklist`](../reference/api.md) and shares an attestation letter.
- **Counterparty risk event** – If a supplier is blacklisted mid-cycle, treasury uses [`transfer`](../reference/api.md) to reroute payments to an approved wallet. If funds were already sent, legal coordinates with issuer to determine whether [`destroyBlackFunds`](../reference/api.md) was triggered and how to recover value.

```mermaid
sequenceDiagram
    participant Enterprise
    participant Governance
    participant LKRC as LKRC Contract
    Enterprise->>Governance: Submit blacklist appeal with documentation
    Governance->>LKRC: removeFromBlacklist(enterpriseWallet)
    LKRC-->>Enterprise: Transfers restored
    Governance-->>Enterprise: Provide resolution memo & policy references
```

**Governance Coordination:** Enterprises should maintain a standing communications channel with issuer governance to receive advance notice of policy updates, scheduled pauses, or changes in blacklist criteria. Align treasury committee minutes with on-chain actions for audit readiness.
