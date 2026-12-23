// The gun models are placed for this vertical field of view.
const VIEWMODEL_FOV = 70;

const tanHalf = (degrees: number) => Math.tan((degrees * Math.PI) / 360);

/**
 * Sideways scale that makes a gun attached to the camera look the way it does at the default field
 * of view. `fov` is the current one, `baseFov` the one chosen before aiming zooms in.
 */
export const resolveViewmodelScale = (fov: number, baseFov: number) =>
  baseFov === VIEWMODEL_FOV ? 1 : tanHalf(fov) / tanHalf((fov * VIEWMODEL_FOV) / baseFov);
