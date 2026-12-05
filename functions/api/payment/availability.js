import { jsonResponse } from "../../_shared.js";

export async function onRequestGet() {
  return jsonResponse({
    available: false,
    message: "Betaling er endnu ikke aktiveret. Din kurv er gemt, men der er ikke oprettet nogen ordre."
  }, 503);
}