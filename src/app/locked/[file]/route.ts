// Card image for a hanLock-encrypted inscription: /locked/{tx}.png prints the
// start of the ciphertext on the QUANTUM INSCRIBED template. Render layer
// only: the gateway (cache layer) reads the row from chain at /data/{tx}.
// A base58 signature is a Solana inscription; a 0x hash is an EVM one, read
// from ?network= (Robinhood when omitted).
import { renderLockedCard } from "@/lib/locked-card/card";

export const runtime = "nodejs";

const GATEWAY_URL = process.env.GATEWAY_URL || "https://gateway.iqlabs.dev";

const SOLANA_SIG = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;
const EVM_HASH = /^0x[a-fA-F0-9]{64}$/;

export async function GET(req: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> {
  const { file } = await params;
  const tx = file.endsWith(".png") ? file.slice(0, -4) : "";
  const evm = EVM_HASH.test(tx);
  if (!evm && !SOLANA_SIG.test(tx)) {
    return Response.json({ error: "expected /locked/{inscription-tx}.png" }, { status: 400 });
  }
  const network = evm ? `?network=${encodeURIComponent(new URL(req.url).searchParams.get("network") ?? "robinhood")}` : "";

  const res = await fetch(`${GATEWAY_URL}/data/${tx}${network}`, { next: { revalidate: 3600 } });
  if (!res.ok) return new Response("not found", { status: 404 });
  let row: { kind?: unknown; body?: unknown } = {};
  try { row = JSON.parse(((await res.json()) as { data: string }).data); } catch { /* not a row */ }
  if (row.kind !== "locked" || typeof row.body !== "string") return new Response("not a locked inscription", { status: 404 });

  return new Response(new Uint8Array(renderLockedCard(row.body)), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      // the ciphertext of a transaction never changes
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}
