# Governance Roles

This page separates what the deployed contracts enforce from what is organisational process. Only the first is on-chain.

## Roles the contracts enforce

LKRC and LKRCSpender use OpenZeppelin `AccessControl`. A role is held by one or more addresses, and the contracts check nothing about who is behind an address. Whether a role needs one signature or several depends entirely on whether its holder is a single key or a multisig.

### LKRC token

| Role | Permissions | Granted and revoked by |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every role except `MINTER_ROLE`. Switch the transfer whitelist on and off. | `DEFAULT_ADMIN_ROLE` |
| `MASTER_MINTER_ROLE` | Add and remove minters and set how much each may mint. | `DEFAULT_ADMIN_ROLE` |
| `MINTER_ROLE` | Mint up to its allowance. Burn its own balance. | `MASTER_MINTER_ROLE` |
| `PAUSER_ROLE` | Pause and unpause transfers, mints and burns. | `DEFAULT_ADMIN_ROLE` |
| `BLACKLISTER_ROLE` | Add and remove accounts from the blacklist. Destroy a blacklisted account's balance. | `DEFAULT_ADMIN_ROLE` |
| `WHITELISTER_ROLE` | Add and remove accounts from the transfer whitelist. | `DEFAULT_ADMIN_ROLE` |
| `UPGRADER_ROLE` | Replace the token's implementation. | `DEFAULT_ADMIN_ROLE` |

### LKRCSpender

| Role | Permissions | Granted and revoked by |
| --- | --- | --- |
| `DEFAULT_ADMIN_ROLE` | Grant and revoke every other role. | `DEFAULT_ADMIN_ROLE` |
| `EXECUTOR_ROLE` | Trigger spends on delegations that leave `executor` unset, within each delegation's rules. | `DEFAULT_ADMIN_ROLE` |
| `PAUSER_ROLE` | Pause and unpause spending. | `DEFAULT_ADMIN_ROLE` |
| `UPGRADER_ROLE` | Replace the spender's implementation. | `DEFAULT_ADMIN_ROLE` |

### What the contracts do not enforce

- **No approval thresholds.** There is no on-chain vote, quorum or supermajority. A threshold exists only when the role holder is a multisig configured with one.
- **No delay.** Role changes and upgrades take effect in the transaction that makes them. A delay exists only when the holder is a timelock.
- **No dual approval for mints.** A minter mints alone, up to the allowance its master minter set.
- **No separation between admin and other roles.** `DEFAULT_ADMIN_ROLE` can grant itself any role it administers, including `UPGRADER_ROLE` and `MASTER_MINTER_ROLE`.

### Recommended holders

| Role | Holder |
| --- | --- |
| `DEFAULT_ADMIN_ROLE`, `UPGRADER_ROLE` (both contracts) | A multisig, with upgrades behind a timelock |
| `MASTER_MINTER_ROLE` | A multisig |
| `MINTER_ROLE` | One address per issuing partner, each with its own allowance |
| `BLACKLISTER_ROLE`, `WHITELISTER_ROLE` | Compliance accounts |
| `PAUSER_ROLE` | An account that can act within minutes, since a pause is easily undone |
| `EXECUTOR_ROLE` | The payments backend's signer, held in a KMS, HSM or MPC service with its own limits |

To move a role, grant it to the new address and then revoke it from the old one. Verify a new `DEFAULT_ADMIN_ROLE` holder can act before the old one renounces, because a mistake there cannot be undone.

## Organisational stakeholders

The parties below take part in running LKRC. Their responsibilities are carried out off-chain and through whichever role addresses they control. The contracts know nothing about them beyond those addresses.

| Stakeholder | Responsibilities | On-chain role they would typically hold |
| --- | --- | --- |
| Governance Council | Policy, onboarding of partners, upgrades and emergency actions | Signers of the multisig holding `DEFAULT_ADMIN_ROLE`, `UPGRADER_ROLE` and `MASTER_MINTER_ROLE` |
| Partner Banks | Fiat liquidity, customer KYC and AML, mint and burn within their credit line | `MINTER_ROLE`, with the credit line set as the minter allowance |
| Custodians | Safekeeping of fiat reserves, reserve attestations, freeze requests | `BLACKLISTER_ROLE` or `PAUSER_ROLE`, or none if they act through the council |
| Auditors | Independent verification of reserves and controls | None. They read public chain data and off-chain records. |

### RACI

| Activity | Governance Council | Partner Banks | Custodians | Auditors |
| --- | --- | --- | --- | --- |
| Set minter allowances | **A/R** | C | C | I |
| Onboard a partner bank | **A/R** | **R** | C | I |
| Mint within an allowance | I | **A/R** | C | I |
| Freeze an account | **A/R** | I | **R** | C |
| Publish a reserve report | C | C | **R** | **A** |
| Upgrade a contract | **A/R** | C | C | I |

**Legend:** **R** = Responsible, **A** = Accountable, **C** = Consulted, **I** = Informed.

## Planned, not implemented

Earlier versions of this page described a `GovernanceCouncil` contract with a 7-of-10 threshold, a `MintingController` requiring partner and custodian signatures for large mints, and an `AuditRegistry` for on-chain audit votes. None of these contracts exist in this repository. If they are built, they would hold the roles above in place of plain multisigs. Until then, treat any such control as process, and see [processes.md](processes.md) for the target workflows.
