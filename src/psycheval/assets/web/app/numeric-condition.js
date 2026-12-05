const comparisons = {
  eq: (a, b) => a === b, lt: (a, b) => a < b, lte: (a, b) => a <= b,
  gt: (a, b) => a > b, gte: (a, b) => a >= b,
};

export function validNumeric(condition) {
  if (!condition || typeof condition !== "object" || Array.isArray(condition)) return false;
  const { op, value, max } = condition;
  if (op === "missing") return Object.keys(condition).length === 1;
  if (!Number.isFinite(value)) return false;
  if (op === "between") return Number.isFinite(max) && value <= max && Object.keys(condition).length === 3;
  return Object.hasOwn(comparisons, op) && Object.keys(condition).length === 2;
}

export function matchesNumeric(condition, value) {
  if (condition.op === "missing") return !Number.isFinite(value);
  if (!Number.isFinite(value)) return false;
  if (condition.op === "between") return value >= condition.value && value <= condition.max;
  return comparisons[condition.op](value, condition.value);
}
