// The encoder alone: the package's decoder is never bundled.
declare module "jpeg-js/lib/encoder" {
  export default function encode(image: { data: Uint8Array; width: number; height: number }, quality?: number): { data: Uint8Array; width: number; height: number };
}
