// REL-307 (#53) master render types shared by the service, the mock and
// the Browser Run renderer.
export interface Crop { x: number; y: number; scale: number }
export interface MasterJob {
  id: string;
  piece_id: string;
  variant_id: string;
  crop: Crop;
  crop_hash: string;
  engine_version: string;
  width_px: number;
  height_px: number;
}
/** `version` names the browser build that drew it, when the renderer only knows it afterwards. */
export interface RenderedMaster { master: Uint8Array; preview: Uint8Array; version?: string }
/** A render that can never succeed for this job: the row fails at once, with this code. */
export class RenderRefused extends Error {
  constructor(public code: string) { super(code); this.name = "RenderRefused"; }
}
/**
 * Renders one master. The real one is the Browser Run page (browser.ts). `inline`: quick enough
 * to run after the response of the request that queued it; otherwise the minute cron runs it.
 */
export interface MasterRenderer { version: string; inline?: boolean; render(job: MasterJob): Promise<RenderedMaster> }
