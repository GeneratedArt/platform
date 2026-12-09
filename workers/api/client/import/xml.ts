/**
 * Streaming tag scanner for GPX `trkpt` and TCX `Trackpoint` (REL-208, #51). Pure.
 *
 * Reads time, heart rate and cadence per point. Position is never read into a result
 * (D14): `lat`/`lon` attributes, `LatitudeDegrees`/`LongitudeDegrees`, `Position` and
 * elevation are skipped without being stored. DOMParser is not used because it is not
 * available in a Web Worker.
 */

export interface TrackPoint {
  time: string | null;
  hr: number;
  cad: number;
}

export class XmlError extends Error {
  constructor(public code: "not_xml" | "health_export_unsupported") {
    super(code);
  }
}

// Local names (namespace prefix stripped) whose text we read inside a point.
const HR_NAMES = new Set(["hr", "heartrate"]);
const CAD_NAMES = new Set(["cad", "cadence", "runcadence"]);

const local = (name: string) => {
  const i = name.indexOf(":");
  return (i >= 0 ? name.slice(i + 1) : name).toLowerCase();
};

export class TrackScanner {
  private buf = "";
  private inPoint = 0; // depth inside trkpt/Trackpoint
  private capture: "time" | "hr" | "cad" | null = null;
  private inHrBpm = false; // TCX <HeartRateBpm><Value>..</Value></HeartRateBpm>
  private text = "";
  private cur: TrackPoint | null = null;
  private sawRoot = false;
  private root = "";
  private rootClosed = false;
  points = 0;

  constructor(private onPoint: (p: TrackPoint) => void) {}

  push(chunk: string): void {
    this.buf += chunk;
    let i = 0;
    const b = this.buf;
    for (;;) {
      const lt = b.indexOf("<", i);
      if (lt < 0) {
        if (this.capture) this.text += b.slice(i);
        this.buf = "";
        return;
      }
      if (this.capture && lt > i) this.text += b.slice(i, lt);
      if (b.startsWith("<!--", lt)) {
        const e = b.indexOf("-->", lt + 4);
        if (e < 0) { this.buf = b.slice(lt); return; }
        i = e + 3; continue;
      }
      if (b.startsWith("<![CDATA[", lt)) {
        const e = b.indexOf("]]>", lt + 9);
        if (e < 0) { this.buf = b.slice(lt); return; }
        if (this.capture) this.text += b.slice(lt + 9, e);
        i = e + 3; continue;
      }
      const gt = b.indexOf(">", lt);
      if (gt < 0) { this.buf = b.slice(lt); return; }
      const inner = b.slice(lt + 1, gt);
      i = gt + 1;
      const c0 = inner.charCodeAt(0);
      if (c0 === 63 /* ? */ || c0 === 33 /* ! */) continue;
      if (c0 === 47 /* / */) { this.close(local(inner.slice(1).trim())); continue; }
      const self = inner.endsWith("/");
      const body = self ? inner.slice(0, -1) : inner;
      const sp = body.search(/\s/);
      const name = local(sp < 0 ? body : body.slice(0, sp));
      this.open(name, self);
    }
  }

  /**
   * A file that never closes its root element was cut off (a partial download or copy). It is
   * refused as not_xml rather than read as a shorter workout (#51 "malformed XML").
   */
  end(): void {
    if (!this.sawRoot || !this.rootClosed || this.buf.includes("<")) throw new XmlError("not_xml");
  }

  private open(name: string, self: boolean): void {
    if (!this.sawRoot) {
      this.sawRoot = true;
      this.root = name;
      if (self) this.rootClosed = true;
      if (name === "healthdata") throw new XmlError("health_export_unsupported");
      if (name !== "gpx" && name !== "trainingcenterdatabase") throw new XmlError("not_xml");
    }
    if (name === "trkpt" || name === "trackpoint") {
      if (self) { this.emit({ time: null, hr: NaN, cad: NaN }); return; }
      this.inPoint++;
      this.cur = { time: null, hr: NaN, cad: NaN };
      return;
    }
    if (!this.inPoint || self) return;
    if (name === "heartratebpm") { this.inHrBpm = true; return; }
    if (name === "time") this.start("time");
    else if (HR_NAMES.has(name) || (this.inHrBpm && name === "value")) this.start("hr");
    else if (CAD_NAMES.has(name)) this.start("cad");
    // Anything else (ele, Position, LatitudeDegrees, extensions…) is ignored.
  }

  private start(k: "time" | "hr" | "cad"): void {
    this.capture = k;
    this.text = "";
  }

  private close(name: string): void {
    if (name === this.root) this.rootClosed = true;
    if (this.capture && this.cur) {
      const t = this.text.trim();
      if (this.capture === "time") this.cur.time = t;
      else if (this.capture === "hr") this.cur.hr = t === "" ? NaN : Number(t);
      else this.cur.cad = t === "" ? NaN : Number(t);
      this.capture = null;
      this.text = "";
    }
    if (name === "heartratebpm") this.inHrBpm = false;
    if ((name === "trkpt" || name === "trackpoint") && this.inPoint) {
      this.inPoint--;
      if (this.cur) this.emit(this.cur);
      this.cur = null;
    }
  }

  private emit(p: TrackPoint): void {
    this.points++;
    this.onPoint(p);
  }
}
