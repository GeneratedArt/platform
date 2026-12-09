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
export interface RenderedMaster { master: Uint8Array; preview: Uint8Array }
/** Renders one master. The real one is the Browser Run page (REL-005 #29). */
export interface MasterRenderer { version: string; render(job: MasterJob): Promise<RenderedMaster> }
