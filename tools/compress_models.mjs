#!/usr/bin/env node
// Compresses GLB models in place with meshopt (EXT_meshopt_compression).
//
//   mkdir /tmp/glb && cd /tmp/glb && npm install @gltf-transform/core@4 @gltf-transform/extensions@4 \
//     @gltf-transform/functions@4 meshoptimizer
//   node tools/compress_models.mjs /tmp/glb model.glb [more.glb ...]
//
// The packages are only needed here, so they are not dependencies of the client. Positions, joints,
// nodes and animation are kept exactly. Normals, texture coordinates and skin weights are rounded.
// Every loader of a compressed model needs three's MeshoptDecoder (client/src/assets/gltf_loader.ts).
import { createRequire } from 'node:module';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [packageDir, ...files] = process.argv.slice(2);
if (!packageDir || files.length === 0) {
  console.error('usage: compress_models.mjs <directory with the packages> <model.glb>...');
  process.exit(2);
}
const require = createRequire(join(resolve(packageDir), 'package.json'));
const load = (name) => import(pathToFileURL(require.resolve(name)).href);
const interop = (module) => module.default ?? module;
const { NodeIO } = interop(await load('@gltf-transform/core'));
const { ALL_EXTENSIONS, EXTMeshoptCompression } = interop(await load('@gltf-transform/extensions'));
const { quantize, reorder } = interop(await load('@gltf-transform/functions'));
const { MeshoptDecoder, MeshoptEncoder } = interop(await load('meshoptimizer'));
await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready]);

const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });

for (const file of files) {
  const before = readFileSync(file);
  const document = await io.readBinary(before);
  if (document.getRoot().listExtensionsUsed().some((e) => e.extensionName === 'EXT_meshopt_compression')) {
    console.log(`${file}: already compressed`);
    continue;
  }
  await document.transform(
    reorder({ encoder: MeshoptEncoder }),
    quantize({
      pattern: /^(NORMAL|TEXCOORD_\d|WEIGHTS_\d|JOINTS_\d)$/,
      quantizeNormal: 10,
      quantizeTexcoord: 14,
      quantizeWeight: 8
    })
  );
  document
    .createExtension(EXTMeshoptCompression)
    .setRequired(true)
    .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE });
  const after = await io.writeBinary(document);
  writeFileSync(`${file}.tmp`, after);
  renameSync(`${file}.tmp`, file);
  console.log(`${file}: ${before.length} -> ${after.length} bytes`);
}
