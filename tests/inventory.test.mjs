import test from "node:test";
import assert from "node:assert/strict";
import {
  decryptCredential,
  encryptCredential,
  releaseExpiredReservations
} from "../functions/_inventory.js";

test("stock credentials encrypt and decrypt with a valid AES-GCM key", async () => {
  const key = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
  const env = { STOCK_ENCRYPTION_KEY: key };
  const encrypted = await encryptCredential("email@example.com:password", env);
  const decrypted = await decryptCredential(encrypted, env);

  assert.notEqual(encrypted.ciphertext, "email@example.com:password");
  assert.equal(encrypted.nonce.length > 0, true);
  assert.equal(decrypted, "email@example.com:password");
});

test("stock encryption rejects missing and invalid keys", async () => {
  await assert.rejects(
    () => encryptCredential("secret", {}),
    /STOCK_ENCRYPTION_KEY/
  );
  await assert.rejects(
    () => encryptCredential("secret", { STOCK_ENCRYPTION_KEY: "too-short" }),
    /32-byte/
  );
});

test("expired reservations are released through D1 updates", async () => {
  const statements = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...values) {
          statements.push({ sql, values });
          return this;
        },
        async run() {
          return { meta: { changes: 1 } };
        }
      };
    }
  };

  await releaseExpiredReservations({ DB });

  assert.equal(statements.length, 2);
  assert.match(statements[0].sql, /SET reserved_order_id = NULL/);
  assert.match(statements[1].sql, /status = 'cancelled'/);
});
