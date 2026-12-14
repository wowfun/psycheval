const comparisons = {
  eq: (a, b) => a === b, ne: (a, b) => a !== b,
  lt: (a, b) => a < b, lte: (a, b) => a <= b,
  gt: (a, b) => a > b, gte: (a, b) => a >= b,
};

export function validNumeric(condition) {
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) return false;
  const { op, value, max } = condition;
  if (typeof op !== "string") return false;
  const fields = Object.keys(condition).length;
  if (op === "missing" || op === "present") return fields === 1;
  if (!Number.isFinite(value)) return false;
  if (op === "between") {
    const validBounds = Object.hasOwn(condition, "bounds")
      ? fields === 4 && ["[]", "[)", "(]", "()"].includes(condition.bounds)
      : fields === 3;
    return validBounds && Number.isFinite(max) && value <= max;
  }
  return Object.hasOwn(comparisons, op) && fields === 2;
}

export function matchesNumeric(condition, value) {
  if (condition.op === "missing") return !Number.isFinite(value);
  if (!Number.isFinite(value)) return false;
  if (condition.op === "present") return true;
  if (condition.op === "between") {
    const bounds = condition.bounds ?? "[]";
    const above = bounds[0] === "[" ? value >= condition.value : value > condition.value;
    const below = bounds[1] === "]" ? value <= condition.max : value < condition.max;
    return above && below;
  }
  return comparisons[condition.op](value, condition.value);
}
