// Test-only Worker: the real src/index.ts plus fixture export sections
// standing in for pieces (REL-305 #46), proofs (REL-308 #54) and orders
// (REL-400). Synthetic data only; tests fill `fx`.
import worker from "../../src/index";
import { registerExportSection, runExportJobs, buildExport } from "../../src/account/export";

type Piece = { id: string; accountId: string; style_id: string; engine_version: string; captured_at: number; kept_number: string | null; points_q16: number[]; previewKey: string | null };
type Proof = { id: string; accountId: string; piece_id: string; master_sha256: string; renderer_version: string; crop: Record<string, number> | null; imageKey: string | null };
type Order = { ref: string; accountId: string; snapshot: Record<string, unknown>; events: unknown[]; address: Record<string, unknown> | null };

export const fx = { pieces: [] as Piece[], proofs: [] as Proof[], orders: [] as Order[], register: true };

export function registerFixtures(): void {
  registerExportSection({
    name: "pieces",
    async collect(_env, { accountId, addFile }) {
      return fx.pieces
        .filter((p) => p.accountId === accountId)
        .map((p) => ({
          id: p.id,
          style_id: p.style_id,
          engine_version: p.engine_version,
          captured_at: p.captured_at,
          kept_number: p.kept_number,
          provenance_bands: [],
          recipe: { schema_version: 1, points_q16: p.points_q16 },
          file_n: p.previewKey ? addFile({ kind: "preview", key: p.previewKey, content_type: "image/png" }) : null,
        }));
    },
  });
  registerExportSection({
    name: "proofs",
    async collect(_env, { accountId, addFile }) {
      return fx.proofs
        .filter((p) => p.accountId === accountId)
        .map((p) => ({
          id: p.id,
          piece_id: p.piece_id,
          variant_id: "synthetic-variant",
          version: 1,
          crop: p.crop,
          engine_version: "1.0.0",
          approved: true,
          approved_at: 1,
          created_at: 1,
          master_sha256: p.master_sha256,
          renderer_version: p.renderer_version,
          file_n: p.imageKey ? addFile({ kind: "proof_image", key: p.imageKey, content_type: "image/png" }) : null,
        }));
    },
  });
  registerExportSection({
    name: "orders",
    async collect(_env, { accountId }) {
      return fx.orders.filter((o) => o.accountId === accountId).map((o) => ({ ref: o.ref, snapshot: o.snapshot, events: o.events, refunds: [], tracking: null, address: o.address }));
    },
  });
}

export { runExportJobs, buildExport };
export default worker;
