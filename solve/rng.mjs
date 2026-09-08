/** mulberry32 — a tiny, fast, seedable PRNG. Deterministic: a seed reproduces
 *  the whole sequence. Single source so every solver, and any animation that
 *  must reproduce a solver's random draws (the vehicle-routing giant tour must
 *  match the HGS solver's), share one generator instead of hand-synced copies. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
