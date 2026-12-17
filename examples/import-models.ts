import { encodeStrip } from "ply2d";
import { encodePng, parseAseprite, parseGlbToVolume, parseObjToVolume, parseVox } from "ply2d/importers";

// Every importer is zero-dependency and runs in both browsers and Node 20+.
export async function convertExamples(buffers: {
  glb: Uint8Array;
  obj: string;
  mtl?: string;
  vox: Uint8Array;
  aseprite: Uint8Array;
}) {
  const fromGlb = await parseGlbToVolume(buffers.glb, { resolution: 36, colors: 24, fill: true });
  const fromObj = parseObjToVolume(buffers.obj, { mtl: buffers.mtl, resolution: 32, colors: 24 });
  const fromVox = parseVox(buffers.vox);
  const fromAse = await parseAseprite(buffers.aseprite);

  const encoded = encodeStrip(fromGlb);
  const stripPng = await encodePng(encoded.slices);
  return { fromGlb, fromObj, fromVox, fromAse, manifest: encoded.manifest, stripPng };
}
