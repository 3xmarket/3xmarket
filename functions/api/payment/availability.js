import { isInventoryEncryptionConfigured, jsonResponse } from "../../_shared.js";
import { getPaygateConfig } from "../../_paygate.js";

export async function onRequestGet({ env }) {
  return jsonResponse({
    available: Boolean(getPaygateConfig(env)) && isInventoryEncryptionConfigured(env)
  });
}
