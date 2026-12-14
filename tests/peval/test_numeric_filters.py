import sqlite3

import pytest

from psycheval.state.catalog_queries import (
    CatalogQuery,
    parse_numeric_filters,
    query_where,
)
from psycheval.state.numeric_filters import NumericFilter


@pytest.mark.parametrize(
    ("condition", "expected"),
    [
        ({"op": "gt", "value": 0.5}, [1]),
        ({"op": "ne", "value": 0.5}, [0, 1]),
        ({"op": "between", "value": 0, "max": 1}, [0, 0.5, 1]),
        ({"op": "between", "value": 0, "max": 1, "bounds": "(]"}, [0.5, 1]),
        ({"op": "between", "value": 0, "max": 1, "bounds": "[)"}, [0, 0.5]),
        ({"op": "between", "value": 0, "max": 1, "bounds": "()"}, [0.5]),
        ({"op": "missing"}, [None]),
        ({"op": "present"}, [0, 0.5, 1]),
    ],
)
def test_catalog_and_in_memory_filters_agree(condition, expected):
    values = [0, 0.5, 1, None]
    numeric = parse_numeric_filters({"score": condition})
    predicate = numeric[0][1]
    assert [v for v in values if predicate.matches(v)] == expected
    assert predicate.to_dict() == condition
    query = CatalogQuery(state="all", include_unreadable=True, numeric=numeric)
    where, parameters = query_where(query)
    with sqlite3.connect(":memory:") as db:
        db.execute("CREATE TABLE cells(source_key INTEGER)")
        db.execute(
            "CREATE TABLE metric_values(source_key INTEGER, metric_id, metric_scope, value REAL)"
        )
        for key, value in enumerate(values):
            db.execute("INSERT INTO cells VALUES (?)", (key,))
            if value is not None:
                db.execute(
                    "INSERT INTO metric_values VALUES (?, 'score', 'family', ?)",
                    (key, value),
                )
        assert [
            values[row[0]]
            for row in db.execute(
                f"SELECT source_key FROM cells WHERE {where} ORDER BY source_key",
                parameters,
            )
        ] == expected


@pytest.mark.parametrize(
    "condition",
    [
        {"op": "present", "value": 0},
        {"op": "ne", "value": None},
        {"op": "between", "value": 0, "max": 1, "bounds": "invalid"},
        {"op": "between", "value": 1, "max": 0, "bounds": "()"},
    ],
)
def test_invalid_conditions_are_rejected(condition):
    with pytest.raises(ValueError):
        NumericFilter.parse(condition)
