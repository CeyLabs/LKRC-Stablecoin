# Governance Processes

Operational workflows for LKRC and the contract calls each one ends in. The contracts enforce the role on each call. Approvals, reviews and thresholds before the call are organisational process, carried out off-chain or by the multisig that holds the role. See [Governance Roles](roles.md) for the roles.

## Partner onboarding

1. **Application intake.** The partner bank submits its compliance package.
2. **Due diligence.** The governance council's compliance team reviews KYC and AML documentation.
3. **Custodian alignment.** Custodians confirm the reserve account is ready.
4. **Approval.** The governance multisig approves the partner and its credit line.
5. **Activation.** The whitelister adds the partner's addresses with `addToWhitelistBatch`, and the master minter calls `configureMinter(partnerMinter, allowance)` with the credit line as the allowance.

```mermaid
flowchart TD
    A[Partner application] --> B[Compliance review]
    B --> C[Custodian confirmation]
    C --> D[Multisig approval]
    D --> E[addToWhitelistBatch and configureMinter]
    E --> F[Partner active]
```

| Activity | Governance Council | Partner Banks | Custodians | Auditors |
| --- | --- | --- | --- | --- |
| Collect application data | C | **R** | I | I |
| Perform compliance review | **A/R** | C | I | I |
| Confirm reserve setup | C | C | **R** | I |
| Whitelist and configure the minter | **A/R** | I | C | I |

## Mint and burn

1. **Request.** The partner bank confirms a fiat deposit or a redemption.
2. **Checks.** For a mint, the recipient must be whitelisted and not blacklisted, and the amount must fit the minter's remaining allowance. The contract enforces all three.
3. **Execution.** The minter calls `mint(to, amount)`, or `burn(amount)` on tokens returned to it.
4. **Settlement.** Custodians update fiat ledgers, and supply is reconciled against reserves.
5. **Allowance top-up.** When a minter's allowance runs low, the master minter adds to it with `incrementMinterAllowance`, after whatever approval policy requires.

```mermaid
sequenceDiagram
    participant PB as Partner Bank (minter)
    participant MM as Master Minter
    participant LKRC as LKRC Token
    participant CU as Custodian

    MM->>LKRC: configureMinter(partner, allowance)
    PB->>LKRC: mint(client, amount)
    LKRC-->>PB: Allowance reduced, tokens issued
    CU-->>PB: Fiat ledger updated
    PB->>LKRC: burn(amount)
    CU-->>PB: Fiat released
```

There is no on-chain dual approval for a mint. A larger mint is controlled by keeping minter allowances small and requiring approval for each top-up.

## Incident management

1. **Detection.** Monitoring flags abnormal activity from contract events.
2. **Triage.** The incident response team classifies severity.
3. **Containment.** The role holder acts:

    | Situation | Call | Role |
    | --- | --- | --- |
    | Exploit or uncertainty about reserves | `pause()` on the token, the spender or both | Pauser |
    | Compromised or sanctioned account | `addToBlacklist(account)` | Blacklister |
    | Compromised minter | `removeMinter(minter)` | Master minter |
    | Compromised executor key | `pause()` on the spender, `revokeRole(EXECUTOR_ROLE, key)` | Spender pauser and admin |

4. **Communication.** Stakeholders are updated, and a public notice is prepared if severity is high.
5. **Resolution.** Operations resume with `unpause()`. A root cause analysis is written, and any contract change goes through the upgrade process below.

```mermaid
flowchart LR
    Detect[Alert] --> Triage[Triage]
    Triage --> Contain[Pause, blacklist or remove]
    Contain --> Comm[Stakeholder communication]
    Comm --> Resolve[Resolution and root cause]
    Resolve --> Update[Policy change or upgrade]
```

| Task | Governance Council | Partner Banks | Custodians | Auditors |
| --- | --- | --- | --- | --- |
| Classify severity | **A/R** | C | C | I |
| Execute pause or blacklist | **A/R** | I | C | I |
| Communicate externally | **A/R** | C | C | I |
| Verify remediation | **A** | C | C | **R** |

## Contract upgrades

1. **Proposal.** A new implementation is developed, tested and reviewed.
2. **Validation.** `scripts/upgrade.ts` checks its storage layout against the deployed implementation and deploys it.
3. **Proposal.** The multisig reviews the implementation address and the call data, and schedules the `upgradeToAndCall` on the timelock, which holds `UPGRADER_ROLE`.
4. **Wait and execution.** The proposal is public for the timelock's delay, at least 24 hours, and the multisig can cancel it in that time. After the delay the multisig executes it on the timelock, which sends `upgradeToAndCall(newImplementation, data)` to the proxy.
5. **Verification.** The new implementation is verified on BaseScan and the deployment records are committed.

## Audit and reserve reporting

1. **Data collection.** Auditors read on-chain data (`totalSupply()`, `Transfer`, `MinterConfigured`, `DestroyedBlackFunds`) and off-chain bank statements.
2. **Reconciliation.** Custodians and partner banks reconcile reserves against total supply.
3. **Findings.** The audit team drafts its report, and the governance council responds to discrepancies.
4. **Publication.** The final report is published off-chain.

| Activity | Governance Council | Partner Banks | Custodians | Auditors |
| --- | --- | --- | --- | --- |
| Provide financial data | C | **R** | **R** | C |
| Perform reconciliation | C | **R** | **R** | C |
| Draft audit report | I | I | I | **A/R** |
| Approve remediation plan | **A/R** | C | C | C |
| Publish final report | **A** | I | I | **R** |

## Record keeping

Record the transaction hash of every privileged call alongside the decision that authorised it, so on-chain actions can be matched to approvals during an audit.
