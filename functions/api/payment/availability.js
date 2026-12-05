import { jsonResponse } from "../../_shared.js";
import { isPayGateEnabled, payGateUnavailableResponse } from "../../_paygate.js";

export async function onRequestGet({ env } = {}) {
  if (!isPayGateEnabled(env || {})) return payGateUnavailableResponse();
  return jsonResponse({
    available: true,
    message: "Betaling er klar."
  });
}