// Shared candidate comparison for the arrangement stages. Every stage ranks
// routed drawings by the same conflict counts from routingQuality; the stages
// differ only in their gate and in the tie-breakers that follow. A comparator
// returns a negative number when `q` is better than `b`, as Array#sort does.

export const CONFLICTS = Object.freeze(["obstructions", "crossings", "overlaps"]);

/** True when `q` has more of any listed conflict than `b`. */
export const anyWorse = (q, b, keys = CONFLICTS) => keys.some(k => q[k] > b[k]);
/** True when `q` has fewer of any listed conflict than `b`. */
export const anyBetter = (q, b, keys = CONFLICTS) => keys.some(k => q[k] < b[k]);

/**
 * The usual gate: fewer obstructions always win. Otherwise neither crossings
 * nor shared runs may increase, and fewer of either wins.
 */
export function conflictOrder(q, b) {
  if (q.obstructions !== b.obstructions) return q.obstructions - b.obstructions;
  if (q.crossings > b.crossings || q.overlaps > b.overlaps) return 1;
  if (q.crossings < b.crossings || q.overlaps < b.overlaps) return -1;
  return 0;
}

/** A larger value wins once it differs by more than `tolerance` of the larger one. */
export const larger = (key, tolerance = 0) => (q, b) =>
  Math.abs(q[key] - b[key]) > Math.max(q[key], b[key]) * tolerance ? b[key] - q[key] : 0;
/** A smaller value wins once it differs by more than `margin`. */
export const smaller = (key, margin = 0) => (q, b) => Math.abs(q[key] - b[key]) > margin ? q[key] - b[key] : 0;

/**
 * Lexicographic comparator. A step is a quality key (fewer wins) or a
 * comparator. Later steps are evaluated only on a tie, so they may be costly.
 */
export function compareBy(...steps) {
  return (q, b) => {
    for (const step of steps) {
      const order = typeof step === "function" ? step(q, b) : q[step] - b[step];
      if (order) return order;
    }
    return 0;
  };
}
