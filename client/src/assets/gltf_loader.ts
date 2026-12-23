/**
 * The only place that makes a GLTFLoader. The character models are compressed with meshopt
 * (tools/compress_models.mjs), and a loader without the decoder cannot open them.
 */
export const createGltfLoader = async () => {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('three/examples/jsm/loaders/GLTFLoader.js'),
    import('three/examples/jsm/libs/meshopt_decoder.module.js')
  ]);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder?.(MeshoptDecoder);
  return loader;
};
