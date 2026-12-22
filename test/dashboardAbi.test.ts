import { expect } from "chai";
import { Interface } from "ethers";
import { spenderAbiText, tokenAbiText } from "../dashboard/src/abi.js";
import { connectionPromise } from "./helpers/fixture.js";

// The dashboard carries its own hand-written ABI. A signature that drifts from the contracts
// would only show up as a failing call in the browser, so compare it with the compiled ABI here.
describe("Dashboard ABI", () => {
  for (const [name, text] of [
    ["LKRC", tokenAbiText],
    ["LKRCSpender", spenderAbiText],
  ] as const) {
    it(`matches ${name}`, async () => {
      const { ethers } = await connectionPromise;
      const compiled = (await ethers.getContractFactory(name)).interface;
      const known = new Set(compiled.fragments.map((f) => f.format("full")));
      const missing = new Interface(text).fragments.map((f) => f.format("full")).filter((f) => !known.has(f));
      expect(missing).to.deep.equal([]);
    });
  }
});
