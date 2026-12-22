# LKRC dashboard

A static web app for managing LKRC. There is no backend and no database: it reads the contracts straight from an RPC, and every change is a transaction that your Safe or wallet signs.

| Section | What you can do |
| --- | --- |
| Overview | See the supply in circulation, totals, holders and recent activity, look up any address, pause and unpause the token |
| Mint and burn | Mint, burn, add and remove minters, raise and lower their allowances |
| Whitelist, Blacklist | Add and remove one or many addresses, switch the whitelist rule, destroy blacklisted funds |
| Roles | Grant and revoke roles, hand over the admin role |
| Spender | Pause, set the executor limit, manage its roles |

Upgrades are left out on purpose. They go through the timelock, as described in [the main README](../README.md#upgrading-through-the-timelock).

The contract addresses come from the records in [`deployments/`](../deployments), so a new deployment only needs a rebuild.

## Run it

```bash
cd dashboard
npm ci
npm run dev     # http://localhost:5180
```

`npm run build` writes the static site to `dist/`, and `npm test` runs the unit tests.

Nothing shows until a Safe or a wallet is connected. After that, forms the account has no role for are locked, and hovering over them says why. The contracts check the role again on every change.

## Use it with a Safe

The roles belong to a Safe, so the dashboard has to be opened from inside Safe{Wallet}, as a custom Safe App. Connecting an owner's own wallet is not enough, since that wallet holds no role itself.

1. Host the build at an HTTPS address (see below).
2. In [Safe{Wallet}](https://app.safe.global), open the Safe on Base and go to **Apps**, then **My custom apps**, then **Add custom Safe App**. Paste the address.
3. Open it. The Safe's address shows at the top right.

Each change is then proposed to the Safe's queue, and it takes effect once enough owners have signed and it is executed. When several steps belong together, such as whitelisting a recipient and minting to it, they become one Safe transaction, which runs completely or not at all.

For a quick try without hosting, run `npm run dev` and add `http://localhost:5180` as the custom app. The browser may ask to allow Safe to reach your local network.

## Branding

The look is neutral until LKRC's branding is final. Safe will not add an app without an icon, so `public/icon.svg` is a plain grey square. Replace it, and the colours at the top of `src/styles.css`, when there is a brand.

## Host it

Any static host works. [`vercel.json`](vercel.json) has the two headers that matter, for Vercel with `dashboard` as the root directory (turn on "Include files outside the root directory", since the build reads `../deployments`). On another host, set the same ones:

- `manifest.json` needs `Access-Control-Allow-Origin`, or Safe cannot add the app.
- `Content-Security-Policy: frame-ancestors 'self' https://app.safe.global` stops other sites from framing the page. Do not send `X-Frame-Options`, which would block Safe too.

Treat the hosting account and domain like a key. Someone who can change the page can change what it proposes, so owners should still read each transaction in the Safe before signing.

## RPC

By default it uses Base's public RPC, which is rate limited. Set your own in `.env.local` (see [`.env.example`](.env.example)). The value ends up in the public page, so restrict the key to the dashboard's domain.

The contracts cannot list who is whitelisted or who holds a role, so the dashboard rebuilds those lists from the contracts' events. The first visit reads everything since the deployment, and later visits only the new blocks. If the RPC leaves events out and the totals do not add up to the supply, the page says so. Looking up a single address always asks the contract directly.

## Try it on a local chain

```bash
npx hardhat node                                              # in the repository root
npx hardhat run scripts/deploy-timelock.ts --network localhost
npx hardhat run scripts/deploy.ts --network localhost
npx hardhat run scripts/deploy-spender.ts --network localhost
```

`npm run dev` then offers a **Local** network. It is never part of a build.
