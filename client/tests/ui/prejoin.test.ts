import { afterEach, describe, expect, it, vi } from 'vitest';

const rendererCtor = vi.fn();

vi.mock('three', async (importOriginal) => ({
  ...(await importOriginal<typeof import('three')>()),
  WebGLRenderer: class {
    constructor() {
      rendererCtor();
    }
    setPixelRatio() {}
    setClearColor() {}
    setSize() {}
    render() {}
    dispose() {}
  }
}));
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', () => ({
  GLTFLoader: class {
    load() {}
  }
}));

import { loadCharacterCatalog } from '../../src/characters/catalog';
import { createPrejoinOverlay } from '../../src/ui/prejoin';

const entry = { id: 'a', displayName: 'A', modelUrl: '/models/a.glb' };
const catalog = { defaultId: 'a', entries: [entry] };
const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('prejoin preview', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    rendererCtor.mockReset();
  });

  it('does not start a renderer once the overlay is disposed', async () => {
    vi.stubGlobal('WebGLRenderingContext', class {});

    // The first overlay proves the preview starts, and loads the lazy modules the second one waits on.
    const overlay = createPrejoinOverlay(document, { catalog });
    await vi.waitFor(() => expect(rendererCtor).toHaveBeenCalledTimes(1), { timeout: 10000 });
    overlay.dispose();

    createPrejoinOverlay(document, { catalog }).dispose();
    await flush();
    expect(rendererCtor).toHaveBeenCalledTimes(1);
  }, 15000);

  it('submits a listed character when the stored one no longer exists', async () => {
    const submitWith = async (characters: Parameters<typeof createPrejoinOverlay>[1]['catalog']) => {
      const overlay = createPrejoinOverlay(document, {
        catalog: characters,
        initialProfile: { nickname: 'Pilot', characterId: 'removed' }
      });
      overlay.element.querySelector<HTMLButtonElement>('.prejoin-join')!.click();
      const profile = await overlay.waitForSubmit();
      overlay.dispose();
      return profile.characterId;
    };
    expect(await submitWith(catalog)).toBe('a');

    // A manifest that failed to load proves nothing about the stored character.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await submitWith(await loadCharacterCatalog('test://missing'))).toBe('removed');
  });
});
