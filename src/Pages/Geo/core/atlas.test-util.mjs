// Shared by the node suites: the atlas, read the way node can (the page gets
// it through a bundler import instead; see Geo.jsx).
import { createRequire } from "node:module";
import { buildWorld } from "./world.mjs";

const require = createRequire(import.meta.url);
export const topology = require("world-atlas/countries-50m.json");
export const world = buildWorld(topology);
export const named = (name) => {
  const place = world.places.find((p) => p.name === name);
  if (!place) throw new Error(`no place called ${name}`);
  return place;
};
