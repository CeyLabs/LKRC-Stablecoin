# LKRC Stablecoin Lightpaper

## Executive Summary

LKRC is a stablecoin backed by the Sri Lankan Rupee (LKR). It is an ERC-20 token on Base, an Ethereum layer 2 network. Each LKRC is meant to be backed 1:1 by LKR held in a Sri Lankan bank account. New tokens are issued only by approved minters, each within a limit set by a master minter, after the matching LKR deposit has been checked off chain. The issuance model is similar to Wrapped Bitcoin (wBTC) and USDC.

The contracts are a proof of concept. They are fully tested but have not yet been audited, and they are deployed only on the Base Sepolia test network.

## Introduction

LKRC links Sri Lankan banking with public blockchains. It gives businesses and users a digital rupee that settles in seconds, can be paid without the payer holding ETH for gas, and carries the controls a regulated issuer needs: allowlisting, sanctions blocking, emergency pause and a full on-chain audit trail.

## Token Specifications

- **Name**: LKRC Token
- **Symbol**: LKRC
- **Standard**: ERC-20, with EIP-2612 (permit) and EIP-3009 (transfer with authorization)
- **Decimals**: 18
- **Backing**: 1:1 Sri Lankan Rupee (LKR)
- **Network**: Base (Ethereum layer 2); currently on Base Sepolia testnet
- **Contracts**: upgradeable (UUPS proxy), built on OpenZeppelin v5

## Issuance Model

### Custody (similar to wBTC)
- **Bank reserves**: LKR reserves are held in a Sri Lankan bank account.
- **Approved merchants**: KYC/AML-verified entities can deposit LKR and request new tokens.
- **Off-chain verification**: each deposit is confirmed through the bank before tokens are minted.
- **Capped minting on chain**: only accounts with the minter role can mint, and each minter can mint only up to the allowance the master minter gives it. This is the same model USDC uses.

### Merchant Workflow
1. **Onboarding**: the merchant passes KYC/AML and its wallet is added to the whitelist.
2. **Deposit**: the merchant deposits LKR to the reserve account.
3. **Verification**: the deposit is confirmed with the bank.
4. **Minting**: a minter mints the matching amount of LKRC, using up that much of its allowance. Tokens can only be minted to a whitelisted wallet.
5. **Redemption**: to redeem, tokens are returned to a minter and burned, and the LKR is paid out from the reserves.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "themeVariables": {"fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "fontSize": "15px", "primaryColor": "#EAF1FB", "primaryBorderColor": "#1D4E89", "primaryTextColor": "#0B2545", "secondaryColor": "#F1F5F9", "tertiaryColor": "#FFFFFF", "lineColor": "#64748B", "textColor": "#0B2545", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "actorBkg": "#0B2545", "actorBorder": "#0B2545", "actorTextColor": "#FFFFFF", "actorLineColor": "#94A3B8", "signalColor": "#475569", "signalTextColor": "#0B2545", "labelBoxBkgColor": "#EAF1FB", "labelBoxBorderColor": "#1D4E89", "labelTextColor": "#0B2545", "loopTextColor": "#0B2545", "noteBkgColor": "#FFF7E6", "noteBorderColor": "#D4A017", "noteTextColor": "#0B2545", "activationBkgColor": "#EAF1FB", "sequenceNumberColor": "#FFFFFF"}, "sequence": {"mirrorActors": false, "actorMargin": 70, "width": 180, "height": 56, "boxMargin": 12, "messageMargin": 42, "noteMargin": 12, "wrap": true, "useMaxWidth": true}}}%%
sequenceDiagram
    autonumber
    participant M as Merchant
    participant B as LKR reserve<br/>account
    participant I as Issuer<br/>operations
    participant T as LKRC token
    rect rgb(248, 250, 252)
    Note over M,T: Issuance
    M->>B: Deposit LKR
    B-->>I: Deposit confirmed
    I->>T: mint(merchant, amount)
    Note over I,T: Token checks pause, lists and minter allowance
    T-->>M: LKRC credited
    end
    rect rgb(248, 250, 252)
    Note over M,T: Redemption
    M->>T: transfer(minter, amount)
    I->>T: burn(amount)
    I->>B: Release LKR
    B-->>M: LKR paid out
    end
```

## Smart Contract Design

LKRC is made of three contracts. The token and the spender each sit behind their own upgradeable proxy, and the timelock controls upgrades to both.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "themeVariables": {"fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "fontSize": "15px", "primaryColor": "#EAF1FB", "primaryBorderColor": "#1D4E89", "primaryTextColor": "#0B2545", "secondaryColor": "#F1F5F9", "tertiaryColor": "#FFFFFF", "lineColor": "#64748B", "textColor": "#0B2545", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "actorBkg": "#0B2545", "actorBorder": "#0B2545", "actorTextColor": "#FFFFFF", "actorLineColor": "#94A3B8", "signalColor": "#475569", "signalTextColor": "#0B2545", "labelBoxBkgColor": "#EAF1FB", "labelBoxBorderColor": "#1D4E89", "labelTextColor": "#0B2545", "loopTextColor": "#0B2545", "noteBkgColor": "#FFF7E6", "noteBorderColor": "#D4A017", "noteTextColor": "#0B2545", "activationBkgColor": "#EAF1FB", "sequenceNumberColor": "#FFFFFF"}, "flowchart": {"curve": "basis", "nodeSpacing": 40, "rankSpacing": 55, "padding": 14, "wrappingWidth": 320, "htmlLabels": true, "useMaxWidth": true}}}%%
flowchart LR
    Gov["<b>Governance multisigs</b><br/>Admin · Master minter<br/>Pauser · Compliance"]
    Backend["Payments backend"]
    Holder["Token holders"]
    Relayer["Relayer"]
    TL["<b>LKRCTimelock</b><br/>24h upgrade delay"]
    Minter["<b>Minters</b><br/>capped allowances"]
    Spender["<b>LKRCSpender</b><br/>delegated payments"]
    Token["<b>LKRC token</b><br/>ERC-20 on Base"]

    Gov -->|"proposes upgrades"| TL
    Gov -->|"sets allowances"| Minter
    Gov -->|"roles · pause · lists"| Token
    TL -->|"upgrades"| Spender
    TL -->|"upgrades"| Token
    Minter -->|"mint · burn"| Token
    Backend -->|"spend"| Spender
    Holder -->|"delegate"| Spender
    Holder -->|"transfer · approve"| Token
    Relayer -->|"signed permits and payments"| Token
    Spender -->|"transferFrom"| Token

    classDef gov fill:#0B2545,stroke:#0B2545,color:#FFFFFF
    classDef chain fill:#EAF1FB,stroke:#1D4E89,stroke-width:2px,color:#0B2545
    classDef actor fill:#FFFFFF,stroke:#94A3B8,color:#0B2545
    classDef lock fill:#FFF7E6,stroke:#D4A017,stroke-width:2px,color:#0B2545
    classDef check fill:#FFFFFF,stroke:#1D4E89,color:#0B2545
    classDef bad fill:#FDF0EF,stroke:#C0392B,color:#7B241C,font-size:13px
    classDef good fill:#E8F5EE,stroke:#1E8449,stroke-width:2px,color:#145A32
    class Gov gov
    class Spender,Token chain
    class Backend,Holder,Relayer,Minter actor
    class TL lock
```

### LKRC token
- **Separate roles instead of one owner**: admin, master minter, minter, pauser, blacklister, whitelister and upgrader are distinct roles, so no single key controls everything. In production, each sensitive role is meant to be held by a multisig (such as a Safe).
- **Minter allowances**: every mint uses up the minter's allowance; the master minter can raise, lower or remove it at any time.
- **Whitelist**: transfers only go through when both the sender and the recipient are whitelisted. The admin can switch this rule off later, for example once the token is opened to wider use.
- **Blacklist**: sanctioned or compromised addresses can be blocked from sending, receiving, approving or minting, and their balance can be burned (`destroyBlackFunds`).
- **Emergency pause**: stops transfers and mints. Burns still work, so funds can be seized during an incident.
- **Gasless approvals and payments**: holders can approve by signature (EIP-2612) and sign individual payments that someone else submits (EIP-3009, the standard USDC and Coinbase's x402 use). Smart-contract wallets such as Safes and passkey wallets can sign too (ERC-1271).
- **Protection against address poisoning**: third parties cannot create zero-value transfers between other people's wallets.

### LKRCSpender (delegated payments)
- Lets a holder give a payments backend limited, revocable permission to charge their wallet, for subscriptions, bills and merchant top-ups.
- Each delegation sets a per-payment cap, a cap per time window, an expiry and optionally a fixed payee. The holder can revoke it at any time, or stop everything by setting their token allowance to zero.
- Also accepts one-off payments signed by the holder and submitted by a relayer, so the holder's wallet never needs ETH.
- An executor limit caps how much the backend's keys can move in total per window, limiting the damage if one is stolen.
- The spender never holds funds: every payment still goes through the token's pause, blacklist and whitelist rules.

Every delegated payment has to pass each of these checks, so the holder's own allowance is always the hard ceiling:

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "themeVariables": {"fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "fontSize": "15px", "primaryColor": "#EAF1FB", "primaryBorderColor": "#1D4E89", "primaryTextColor": "#0B2545", "secondaryColor": "#F1F5F9", "tertiaryColor": "#FFFFFF", "lineColor": "#64748B", "textColor": "#0B2545", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "actorBkg": "#0B2545", "actorBorder": "#0B2545", "actorTextColor": "#FFFFFF", "actorLineColor": "#94A3B8", "signalColor": "#475569", "signalTextColor": "#0B2545", "labelBoxBkgColor": "#EAF1FB", "labelBoxBorderColor": "#1D4E89", "labelTextColor": "#0B2545", "loopTextColor": "#0B2545", "noteBkgColor": "#FFF7E6", "noteBorderColor": "#D4A017", "noteTextColor": "#0B2545", "activationBkgColor": "#EAF1FB", "sequenceNumberColor": "#FFFFFF"}, "flowchart": {"curve": "basis", "nodeSpacing": 40, "rankSpacing": 55, "padding": 14, "wrappingWidth": 320, "htmlLabels": true, "useMaxWidth": true}}}%%
flowchart TB
    S(["Backend calls <b>spend</b>"])
    C1["<b>1</b> · Spender not paused<br/><i>else EnforcedPause</i>"]
    S --> C1
    C2["<b>2</b> · Delegation exists, owner matches,<br/>not revoked<br/><i>else DelegationNotFound · OwnerMismatch · DelegationIsRevoked</i>"]
    C1 --> C2
    C3["<b>3</b> · Caller is the executor<br/>and not blacklisted<br/><i>else NotExecutor · CallerBlacklisted</i>"]
    C2 --> C3
    C4["<b>4</b> · Not expired, payee allowed<br/><i>else DelegationExpired · PayeeNotAllowed</i>"]
    C3 --> C4
    C5["<b>5</b> · Within per-payment cap<br/><i>else PerSpendLimitExceeded</i>"]
    C4 --> C5
    C6["<b>6</b> · Platform-managed only:<br/>within executor limit<br/><i>else ExecutorLimitExceeded</i>"]
    C5 --> C6
    C7["<b>7</b> · Within the window's cap<br/><i>else PeriodLimitExceeded</i>"]
    C6 --> C7
    C8["<b>8</b> · Token transferFrom:<br/>allowance, balance, token rules<br/><i>else a token error, such as AccountNotWhitelisted</i>"]
    C7 --> C8
    OK(["Payment made"])
    C8 -->|"all checks pass"| OK
    N["Any failed check reverts:<br/>nothing is charged"]
    OK ~~~ N

    classDef gov fill:#0B2545,stroke:#0B2545,color:#FFFFFF
    classDef chain fill:#EAF1FB,stroke:#1D4E89,stroke-width:2px,color:#0B2545
    classDef actor fill:#FFFFFF,stroke:#94A3B8,color:#0B2545
    classDef lock fill:#FFF7E6,stroke:#D4A017,stroke-width:2px,color:#0B2545
    classDef check fill:#FFFFFF,stroke:#1D4E89,color:#0B2545
    classDef bad fill:#FDF0EF,stroke:#C0392B,color:#7B241C,font-size:13px
    classDef good fill:#E8F5EE,stroke:#1E8449,stroke-width:2px,color:#145A32
    class S actor
    class C1,C2,C3,C4,C5,C6,C7,C8 check
    class N bad
    class OK good
```

### LKRCTimelock (upgrade delay)
- Holds the upgrade role on both the token and the spender. Not even the admin can grant that role.
- Every upgrade must be scheduled publicly and wait at least 24 hours before it can be carried out, and it can be cancelled during that time.

```mermaid
%%{init: {"theme": "base", "fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "themeVariables": {"fontFamily": "Inter, Segoe UI, Helvetica, Arial, sans-serif", "fontSize": "15px", "primaryColor": "#EAF1FB", "primaryBorderColor": "#1D4E89", "primaryTextColor": "#0B2545", "secondaryColor": "#F1F5F9", "tertiaryColor": "#FFFFFF", "lineColor": "#64748B", "textColor": "#0B2545", "edgeLabelBackground": "#FFFFFF", "clusterBkg": "#F8FAFC", "clusterBorder": "#CBD5E1", "actorBkg": "#0B2545", "actorBorder": "#0B2545", "actorTextColor": "#FFFFFF", "actorLineColor": "#94A3B8", "signalColor": "#475569", "signalTextColor": "#0B2545", "labelBoxBkgColor": "#EAF1FB", "labelBoxBorderColor": "#1D4E89", "labelTextColor": "#0B2545", "loopTextColor": "#0B2545", "noteBkgColor": "#FFF7E6", "noteBorderColor": "#D4A017", "noteTextColor": "#0B2545", "activationBkgColor": "#EAF1FB", "sequenceNumberColor": "#FFFFFF"}, "sequence": {"mirrorActors": false, "actorMargin": 70, "width": 180, "height": 56, "boxMargin": 12, "messageMargin": 42, "noteMargin": 12, "wrap": true, "useMaxWidth": true}}}%%
sequenceDiagram
    participant S as Admin multisig<br/>(proposer)
    participant TL as LKRCTimelock
    participant P as Token or<br/>Spender proxy
    participant U as Holders<br/>and public
    rect rgb(248, 250, 252)
    S->>TL: schedule(upgrade)
    TL-->>U: Upgrade visible on chain
    Note over S,TL: Waits at least 24 hours, can be cancelled
    alt Problem found
        S->>TL: cancel(upgrade)
    else Delay passed
        TL->>P: Upgrade to new version
        Note over P,U: Balances and settings kept
    end
    end
```

### Admin safeguards
- The admin role is handed over in two steps with a delay: the new admin must accept it, so a mistyped address cannot take it.
- On Base mainnet, the deployment scripts refuse to run unless the key roles are held by contracts (multisigs), the upgrader is a timelock of at least 24 hours, the admin handover delay is at least 24 hours and the spender has an executor limit.

## Key Features

### Reserve Management
- **1:1 LKR backing**: every LKRC is meant to be matched by LKR in the reserve account.
- **Bank-confirmed issuance**: tokens are minted only after the deposit is confirmed.
- **Transparent supply**: total supply and every mint and burn are public on chain.
- **Reserve attestations** (planned): regular, independent reports comparing reserves with supply.

### Compliance & Security
- **Whitelist and blacklist**, with batch operations for onboarding and sanctions updates.
- **Fund destruction** for blacklisted addresses.
- **Emergency pause** of transfers and mints.
- **Audit trail**: every mint, burn, role change and list change emits an event for regulatory reporting.

### Payments
- **Gasless payments** by signature, submitted by a relayer.
- **Recurring and on-demand payments** through capped, revocable delegations.

## Use Cases

### Cross-Border Payments
- **Remittances**: fast, low-cost transfers into Sri Lanka.
- **International trade**: settlement in an LKR-backed digital currency.

### Local Economy
- **Digital payments and e-commerce**: a stable digital rupee for online purchases.
- **Subscriptions and bills**: recurring payments through delegated spending.
- **Business settlements**: efficient B2B payments with an on-chain record.

### DeFi
- **DeFi integration** (later phase): LKRC as collateral or liquidity, once the whitelist rules allow it.

## Risk Management

### Technical Risks
- **Smart contract risk**: built on OpenZeppelin's audited libraries and covered by an extensive test suite; an independent audit of LKRC's own contracts is planned before mainnet.
- **Upgrade risk**: upgrades go through a 24-hour public timelock and can be cancelled.
- **Key management**: sensitive roles held by multisigs; backend keys limited by the executor limit.

### Operational Risks
- **Bank risk**: reserves held with a regulated Sri Lankan bank.
- **Merchant risk**: KYC/AML verification and ongoing monitoring; each minter is capped by its allowance and can be removed or blacklisted.
- **Regulatory risk**: designed for compliance with Sri Lankan financial regulations.

## Comparison with Similar Projects

| Feature | LKRC | wBTC | USDC |
|---------|------|------|------|
| Backing asset | Sri Lankan Rupee | Bitcoin | US Dollar |
| Issuance | Approved merchants, capped minters | Approved merchants | Issuer, capped minters |
| Deposit verification | Bank confirmation | Bitcoin network | Bank reserves, attestations |
| Transfer allowlist | Yes (can be switched off) | No | No |
| Blacklist and pause | Yes | Pause only | Yes |
| Gasless payments (EIP-3009) | Yes | No | Yes |

## Roadmap

### Phase 1: Foundation
- Smart contracts built and tested (done)
- Base Sepolia test deployment (done)
- Independent security audit
- Banking partnership and merchant onboarding system

### Phase 2: Operations
- Base mainnet launch with initial merchant partners
- Integration with Sri Lankan exchanges
- Mobile app development

### Phase 3: Expansion
- Cross-border payment partnerships
- DeFi protocol integrations
- Regional market expansion

## Conclusion

LKRC combines real LKR reserves, bank-confirmed issuance and capped, role-based minting with modern payment features such as gasless and delegated payments. Its compliance controls, upgrade timelock and multisig governance are designed for a regulated issuer, providing a foundation for both local digital payments and cross-border use.

---

**Disclaimer**: This lightpaper is for informational purposes only and does not constitute financial advice. The LKRC contracts have not yet been independently audited. LKRC involves smart contract risks and regulatory considerations that should be carefully evaluated before use.
