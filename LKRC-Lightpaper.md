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
sequenceDiagram
    autonumber
    participant M as Merchant
    participant B as LKR reserve account
    participant I as Issuer operations
    participant T as LKRC token
    Note over M,T: Issuance
    M->>B: Deposit LKR
    B-->>I: Deposit confirmed
    I->>T: mint(merchant, amount) by a minter
    Note over T: Checks pause, lists and allowance
    T-->>M: LKRC credited
    Note over M,T: Redemption
    M->>T: transfer(minter, amount)
    I->>T: burn(amount)
    I->>B: Release LKR
    B-->>M: LKR paid out
```

## Smart Contract Design

LKRC is made of three contracts. The token and the spender each sit behind their own upgradeable proxy, and the timelock controls upgrades to both.

```mermaid
graph TD
    subgraph Gov["Governance (multisigs)"]
        Admin["Admin"]
        Ops["Master minter, pauser, compliance"]
    end
    TL["LKRCTimelock (24h delay)"]
    Minter["Minters"]
    subgraph Contracts["On chain"]
        Token["LKRC token"]
        Spender["LKRCSpender"]
    end
    subgraph Users["Users and services"]
        Holder["Token holders"]
        Relayer["Relayer"]
        Backend["Payments backend"]
    end

    Admin -->|"proposes upgrades"| TL
    TL -->|"upgrades after delay"| Contracts
    Admin -->|"roles, settings"| Contracts
    Ops -->|"allowances"| Minter
    Ops -->|"pause, blacklist, whitelist"| Contracts
    Minter -->|"mint, burn"| Token
    Spender -->|"transferFrom"| Token
    Holder -->|"transfer, approve, delegate"| Contracts
    Relayer -->|"signed permits and payments"| Contracts
    Backend -->|"spend"| Spender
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
flowchart TD
    A["Backend calls spend(id, holder, to, amount)"] --> B{"Spender paused?"}
    B -->|Yes| X["Rejected"]
    B -->|No| C{"Delegation active, not revoked or expired?"}
    C -->|No| X
    C -->|Yes| D{"Right executor and payee?"}
    D -->|No| X
    D -->|Yes| E{"Within per-payment and per-window caps?"}
    E -->|No| X
    E -->|Yes| F{"If platform-managed: within the executor limit?"}
    F -->|No| X
    F -->|Yes| G["Token transferFrom(holder, to, amount)"]
    G --> H{"Holder allowance, pause, blacklist, whitelist OK?"}
    H -->|No| X
    H -->|Yes| OK["Payment made"]
```

### LKRCTimelock (upgrade delay)
- Holds the upgrade role on both the token and the spender. Not even the admin can grant that role.
- Every upgrade must be scheduled publicly and wait at least 24 hours before it can be carried out, and it can be cancelled during that time.

```mermaid
sequenceDiagram
    participant S as Admin multisig (proposer)
    participant TL as LKRCTimelock
    participant P as Token or spender proxy
    participant U as Holders and public
    S->>TL: schedule(upgrade)
    TL-->>U: Upgrade visible on chain
    Note over TL: Waits at least 24 hours
    alt Problem found
        S->>TL: cancel(upgrade)
    else Delay passed
        TL->>P: upgradeToAndCall(new implementation)
        Note over P: Balances and settings kept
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
