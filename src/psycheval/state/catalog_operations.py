"""Background work between short, serialized catalog commits."""

import threading
from collections import OrderedDict
from copy import deepcopy
from time import monotonic
from uuid import uuid4

from psycheval.state.catalog_queries import OperationStatus


class BatchOperations:
    def __init__(self):
        self._lock = threading.Lock()
        self._threads = {}
        self._active = {}
        self._completed = OrderedDict()
        self._closing = threading.Event()

    def check_running(self):
        if self._closing.is_set():
            raise RuntimeError("Catalog shutting down")

    def is_worker(self):
        with self._lock:
            return threading.current_thread() in self._threads.values()

    def start(self, kind, action):
        status = OperationStatus(uuid4().hex, kind, "queued", 0, 1)

        def progress(phase, completed, total):
            self.check_running()
            with self._lock:
                status.item_progress = dict(
                    phase=phase, completed=completed, total=total
                )

        def run():
            with self._lock:
                status.state = "running"
            try:
                self.check_running()
                result = {"index": 0, "status": "ok", **action(progress)}
            except Exception as exc:  # noqa: BLE001 - background operation boundary
                result = {"index": 0, "status": "error", "error": str(exc)}
            with self._lock:
                failed = result["status"] == "error"
                (status.failures if failed else status.successes).append(result)
                status.state = "failed" if failed else "completed"
                status.completed = 1
                del self._threads[kind]
                self._completed[status.operation_id] = self._active.pop(
                    status.operation_id
                )
                while len(self._completed) > 16:
                    self._completed.popitem(last=False)

        with self._lock:
            self.check_running()
            if kind in self._threads:
                return None
            thread = threading.Thread(target=run, name=f"peval-{kind}", daemon=True)
            thread.start()
            self._threads[kind] = thread
            self._active[status.operation_id] = status
            return deepcopy(status)

    def lookup(self, operation_id):
        with self._lock:
            return deepcopy(
                self._active.get(operation_id) or self._completed.get(operation_id)
            )

    def close(self):
        with self._lock:
            self._closing.set()
            workers = tuple(self._threads.values())
        deadline = monotonic() + 5
        for thread in workers:
            if thread is not threading.current_thread():
                thread.join(timeout=max(0, deadline - monotonic()))
