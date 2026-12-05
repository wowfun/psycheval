"""Numeric comparisons shared by catalog queries and Job visibility rules."""

from __future__ import annotations

import operator
from dataclasses import dataclass

from psycheval.metric_contract import finite_number


@dataclass(frozen=True)
class NumericFilter:
    op: str
    value: float | None = None
    max: float | None = None

    @classmethod
    def parse(cls, raw):
        if not isinstance(raw, dict):
            raise ValueError("Expected a numeric filter")
        op = raw.get("op")
        if op not in ("eq", "lt", "lte", "gt", "gte", "between", "missing"):
            raise ValueError("Unknown numeric comparison")
        fields = (
            ()
            if op == "missing"
            else ("value", "max")
            if op == "between"
            else ("value",)
        )
        if set(raw) != {"op", *fields} or any(
            finite_number(raw[key]) is None for key in fields
        ):
            raise ValueError("Numeric filters require finite bounds")
        if op == "between" and raw["value"] > raw["max"]:
            raise ValueError("Lower bound exceeds upper bound")
        return cls(op=op, **{key: float(raw[key]) for key in fields})

    def to_dict(self):
        return {key: v for key, v in vars(self).items() if v is not None}

    def matches(self, value):
        if self.op == "missing":
            return value is None
        if value is None:
            return False
        if self.op == "between":
            return self.value <= value <= self.max
        compare = {
            "eq": operator.eq,
            "lt": operator.lt,
            "lte": operator.le,
            "gt": operator.gt,
            "gte": operator.ge,
        }
        return compare[self.op](value, self.value)

    def sql(self, expression):
        if self.op == "missing":
            return f"{expression} IS NULL", []
        if self.op == "between":
            return f"{expression} BETWEEN ? AND ?", [self.value, self.max]
        operator = {"eq": "=", "lt": "<", "lte": "<=", "gt": ">", "gte": ">="}[self.op]
        return f"{expression} {operator} ?", [self.value]
