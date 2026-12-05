import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/payment/availability.js";

test("payment availability explicitly reports that checkout is not enabled", async () => {
  const response = await onRequestGet();
  const result = await response.json();

  assert.equal(response.status, 503);
  assert.equal(result.available, false);
  assert.match(result.message, /ikke aktiveret/i);
});