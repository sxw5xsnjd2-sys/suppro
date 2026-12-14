import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  buildRetiredBarcodeSearchResult,
  readRetiredRequestBarcode,
} from "../_shared/barcode-ai-search-retired.js";

// Retired: no AI lookup and no catalogue writes (see
// _shared/barcode-ai-search-retired.js). The deployed function stays so older
// app builds get a normal "nothing found" answer. The former implementation
// is in git history (commit a1f0d00 and earlier).

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-trace-id, x-latency-flow, x-latency-action",
};

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(
      { error: "Method not allowed.", code: "method_not_allowed" },
      405,
      { Allow: "POST, OPTIONS" },
    );
  }
  const rawBodyText = await request.text().catch(() => "");
  return jsonResponse(buildRetiredBarcodeSearchResult(readRetiredRequestBarcode(rawBodyText)));
});
