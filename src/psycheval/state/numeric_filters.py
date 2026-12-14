"""Numeric comparisons shared by catalog queries and Job visibility rules."""

from __future__ import annotations

import operator
from dataclasses import dataclass

from psycheval.metric_contract import finite_number

_COMPARISONS = {
    "eq": ("=", operator.eq),
    "ne": ("!=", operator.ne),
    "lt": ("<", operator.lt),
    "lte": ("<=", operator.le),
    "gt": (">", operator.gt),
    "gte": (">=", operator.ge),
}
_INTERVALS = ("[]", "[)", "(]", "()")


@dataclass(frozen=True)
class NumericFilter:
    op: str
    value: float | None = None
    max: float | None = None
    bounds: str | None = None

    @classmethod
    def parse(cls, raw):
        if not isinstance(raw, dict):
            raise ValueError("Expected a numeric filter")
        op = raw.get("op")
        if not isinstance(op, str):
            raise ValueError("Unknown numeric comparison")
        if op in ("missing", "present"):
            if set(raw) != {"op"}:
                raise ValueError("Presence tests do not take bounds")
            return cls(op)
        if op == "between":
            if set(raw) not in (
                {"op", "value", "max"},
                {"op", "value", "max", "bounds"},
            ):
                raise ValueError("Expected two interval bounds")
            bounds = raw.get("bounds", "[]")
            if bounds not in _INTERVALS:
                raise ValueError("Invalid interval bounds")
            low, high = finite_number(raw["value"]), finite_number(raw["max"])
            if low is None or high is None or low > high:
                raise ValueError("Expected ordered finite interval bounds")
            return cls(op, float(low), float(high), None if bounds == "[]" else bounds)
        if op not in _COMPARISONS:
            raise ValueError("Unknown numeric comparison")
        if set(raw) != {"op", "value"} or finite_number(raw["value"]) is None:
            raise ValueError("Numeric filters require a finite value")
        return cls(op, float(raw["value"]))

    def to_dict(self):
        return {key: v for key, v in vars(self).items() if v is not None}

    def matches(self, value):
        if self.op == "missing":
            return value is None
        if value is None:
            return False
        if self.op == "present":
            return True
        if self.op == "between":
            bounds = self.bounds or "[]"
            above = value >= self.value if bounds[0] == "[" else value > self.value
            below = value <= self.max if bounds[1] == "]" else value < self.max
            return above and below
        return _COMPARISONS[self.op][1](value, self.value)

    def sql(self, expression):
        if self.op in ("missing", "present"):
            return (
                f"{expression} IS {'NULL' if self.op == 'missing' else 'NOT NULL'}",
                [],
            )
        if self.op == "between":
            if not self.bounds:
                return f"{expression} BETWEEN ? AND ?", [self.value, self.max]
            lower = ">=" if self.bounds[0] == "[" else ">"
            upper = "<=" if self.bounds[1] == "]" else "<"
            # A metric expression can itself be a parameterized lookup.
            return (
                f"EXISTS (SELECT 1 FROM (SELECT {expression} AS measured) "
                f"WHERE measured {lower} ? AND measured {upper} ?)",
                [self.value, self.max],
            )
        return f"{expression} {_COMPARISONS[self.op][0]} ?", [self.value]
