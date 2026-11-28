"""Prepare the mailbox and retain its initial state in the Host preparation log."""

import csv
import hashlib
import json
from datetime import datetime, time, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

SOURCE = Path(__file__).resolve().parent / "assets" / "mailbox_source.csv"
TIMEZONE = ZoneInfo("Asia/Shanghai")
FIELDS = [
    "导出时间",
    "邮件ID",
    "线程ID",
    "文件夹",
    "时间",
    "发件人",
    "收件人",
    "抄送",
    "主题",
    "正文",
    "状态",
]


def prepare(workdir: str) -> None:
    reference = datetime.now(TIMEZONE).replace(microsecond=0)
    monday = reference.date() - timedelta(days=reference.weekday())
    dates = {
        f"week_{name}": (monday + timedelta(days=index)).isoformat()
        for index, name in enumerate(
            [
                "monday",
                "tuesday",
                "wednesday",
                "thursday",
                "friday",
                "saturday",
                "sunday",
            ]
        )
    }
    dates.update(
        today=reference.date().isoformat(),
        review_meeting_date=max(
            monday + timedelta(days=3), reference.date() + timedelta(days=1)
        ).isoformat(),
        outing_date=max(
            monday + timedelta(days=4), reference.date() + timedelta(days=1)
        ).isoformat(),
        intern_meeting_date=max(
            monday + timedelta(days=4), reference.date() + timedelta(days=2)
        ).isoformat(),
        next_monday=(monday + timedelta(days=7)).isoformat(),
        next_wednesday=(monday + timedelta(days=9)).isoformat(),
        expense_month=(reference.date().replace(day=1) - timedelta(days=1)).strftime(
            "%Y-%m"
        ),
    )
    with SOURCE.open(encoding="utf-8", newline="") as stream:
        reader = csv.DictReader(stream)
        required = set(FIELDS) - {"导出时间", "时间"} | {"days_ago", "time"}
        if reader.fieldnames is None or not required.issubset(reader.fieldnames):
            raise ValueError("mailbox source is missing required columns")
        rows = list(reader)

    target = Path(workdir) / "mailbox.csv"
    with target.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(
            stream, fieldnames=FIELDS, quoting=csv.QUOTE_ALL, lineterminator="\n"
        )
        writer.writeheader()
        for row in rows:
            days_ago = int(row["days_ago"])
            clock = time.fromisoformat(row["time"])
            minutes_ago = 18 * 60 - clock.hour * 60 - clock.minute
            if days_ago < 0 or minutes_ago < 0:
                raise ValueError(f"invalid message age for {row['邮件ID']}")
            stamp = reference - timedelta(days=days_ago, minutes=minutes_ago)
            prepared = {
                key: row[key] for key in FIELDS if key not in {"导出时间", "时间"}
            }
            for key in ("主题", "正文"):
                prepared[key] = prepared[key].format_map(dates)
            prepared.update(
                {"导出时间": reference.isoformat(), "时间": stamp.isoformat()}
            )
            writer.writerow(prepared)

    # Host retains stdout at the Trial root, outside the Agent workspace.
    print(
        json.dumps(
            {
                "email_triage_initial": {
                    "version": 1,
                    "reference_time": reference.isoformat(),
                    "mailbox_sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
                },
            }
        ),
        flush=True,
    )
