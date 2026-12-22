import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAmount, parseAddress, parseAddressList, parseAmount } from "./format.ts";

test("amounts", () => {
  assert.equal(parseAmount("1,000,000.5"), 1_000_000_500000000000000000n);
  assert.equal(parseAmount("0.000000000000000001"), 1n);
  for (const bad of ["", "0", "-1", "1,5", "1e6", "1.", "0x10", "1.0000000000000000001", "1 000"]) {
    assert.equal(parseAmount(bad), undefined, bad);
  }
  assert.equal(formatAmount(1_234_567_500000000000000000n), "1,234,567.5");
  assert.equal(formatAmount(0n), "0");
});

test("addresses", () => {
  const address = "0x96Ea2Fc8A955cFE36Ba1100406E081Fb088b7f12";
  assert.equal(parseAddress(` ${address.toLowerCase()} `), address);
  assert.equal(parseAddress(address.replace("Ea", "eA")), undefined, "wrong checksum");
  assert.equal(parseAddress(`0x${"0".repeat(40)}`), undefined, "zero address");
  assert.deepEqual(parseAddressList(`${address}, ${address.toLowerCase()}\nnope`), {
    valid: [address],
    invalid: ["nope"],
  });
});
