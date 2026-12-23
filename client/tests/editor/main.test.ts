import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WEAPON_DEFS } from '../../src/weapons/config';

vi.mock('three', async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  WebGLRenderer: class {
    domElement: HTMLCanvasElement;
    constructor({ canvas }: { canvas: HTMLCanvasElement }) {
      this.domElement = canvas;
    }
    setPixelRatio() {}
    setSize() {}
    render() {}
  }
}));

vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async () => {
  const { Group } = await import('three');
  return {
    GLTFLoader: class {
      load(_url: string, onLoad: (gltf: unknown) => void) {
        onLoad({ scene: new Group(), animations: [] });
      }
    }
  };
});

vi.mock('three/examples/jsm/controls/OrbitControls.js', async () => {
  const { Vector3 } = await import('three');
  return {
    OrbitControls: class {
      target = new Vector3();
      update() {}
    }
  };
});

vi.mock('three/examples/jsm/controls/TransformControls.js', async () => {
  const { Object3D } = await import('three');
  return {
    TransformControls: class extends Object3D {
      setSpace() {}
      setMode() {}
      attach() {}
      detach() {}
    }
  };
});

const weaponId = WEAPON_DEFS[0]!.id;
const offset = (x: number) => ({ position: [x, 0, 0], rotation: [0, 0, 0], scale: 1 });
const manifest = {
  defaultId: 'alpha',
  entries: [{ id: 'alpha', displayName: 'Alpha', modelUrl: '/alpha.glb', handBone: 'Wrist.R' }]
};
const mounts = {
  entries: [
    {
      characterId: 'alpha',
      handBone: 'Wrist.R',
      weaponOffset: offset(1),
      weaponOffsetsById: { [weaponId]: offset(2) }
    },
    { characterId: 'retired', handBone: 'Hand.R', weaponOffset: offset(3) }
  ]
};

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const exported = () =>
  JSON.parse(byId<HTMLTextAreaElement>('json-output').value) as typeof mounts;

const openEditor = async (files: { manifest?: unknown; mounts?: unknown }) => {
  vi.stubGlobal('fetch', async (url: string) => {
    const body = url.includes('weapon_mounts') ? files.mounts : files.manifest;
    return { ok: body !== undefined, json: async () => body };
  });
  await import('../../src/editor/main');
  await vi.waitFor(() => expect(byId('status-text').textContent).not.toBe(''));
};

describe('weapon mount editor', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubGlobal('requestAnimationFrame', () => 0);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  it('removes a per-weapon override and falls back to the default mount', async () => {
    await openEditor({ manifest, mounts });
    const scope = byId<HTMLSelectElement>('scope-select');
    scope.value = 'weapon';
    scope.dispatchEvent(new Event('change'));
    expect(exported().entries[0]!.weaponOffsetsById?.[weaponId]?.position).toEqual([2, 0, 0]);

    byId('remove-override').click();

    expect(exported().entries[0]!.weaponOffsetsById).toBeUndefined();
    expect(Number(byId<HTMLInputElement>('pos-x').value)).toBe(1);
  });

  it('keeps mounts for characters that are not in the manifest', async () => {
    await openEditor({ manifest, mounts });
    expect(byId<HTMLButtonElement>('save-file').disabled).toBe(false);
    expect(exported().entries).toEqual(mounts.entries);
  });

  it.each([
    ['character manifest', { mounts }],
    ['mount file', { manifest }]
  ])('disables saving when the %s failed to load', async (_name, files) => {
    await openEditor(files);
    await vi.waitFor(() =>
      expect(byId('status-text').textContent).toContain('Save disabled')
    );
    expect(byId<HTMLButtonElement>('save-file').disabled).toBe(true);
  });

  it('does not create overrides by browsing weapons and scopes', async () => {
    await openEditor({ manifest, mounts });
    const scope = byId<HTMLSelectElement>('scope-select');
    const weapon = byId<HTMLSelectElement>('weapon-select');
    const select = (element: HTMLSelectElement, value: string) => {
      element.value = value;
      element.dispatchEvent(new Event('change'));
    };
    const other = WEAPON_DEFS[1]!.id;
    select(scope, 'weapon');
    byId('remove-override').click();
    select(weapon, other);
    await vi.waitFor(() => expect(Number(byId<HTMLInputElement>('pos-x').value)).toBe(1));
    select(weapon, weaponId);
    select(scope, 'default');
    select(scope, 'weapon');
    expect(exported().entries[0]!.weaponOffsetsById).toBeUndefined();

    const posX = byId<HTMLInputElement>('pos-x');
    posX.value = '4';
    posX.dispatchEvent(new Event('change'));
    expect(exported().entries[0]!.weaponOffsetsById?.[weaponId]?.position).toEqual([4, 0, 0]);
    expect(exported().entries[0]!.weaponOffset.position).toEqual([1, 0, 0]);
  });
});
