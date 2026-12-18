// chest.js: the treasure chest as parts for the app (see chest_solids.js for what it is made of).
//   buildChestParts()            closed: about 60 parts
//   buildChestParts({ open: 108 })   the lid swung up 108 degrees, velvet lining and a heap of treasure inside: about 70 parts
import { chestSolids } from './chest_solids.js?v=1';
import { partsFromSolids } from './solidmesh.js?v=3';

export function buildChestParts(opts = {}) {
  return partsFromSolids(chestSolids(opts).parts);
}
