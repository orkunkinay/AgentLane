"""Synchronous AgentLane child client. Use one instance per supervised process.

Only the trusted parent defines callable aliases. No browser, file, network or
provider handles cross the protocol. The parent controls termination deadlines.
"""
import json
import math
import re
import sys
from threading import Lock
from typing import Any, BinaryIO, Optional


class PortError(RuntimeError):
    """A rejected call or a stopped port. Never replay an uncertain operation."""

    def __init__(self, code: str, may_have_executed: bool) -> None:
        super().__init__(code)
        self.code = code
        self.may_have_executed = may_have_executed


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate key")
    return result


def _invalid(value: str) -> None:
    raise ValueError("Invalid number")


def _finite(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("Non-finite number")
    return number


class AgentLanePort:
    """Use request() with an operator-provided name. Stdout is protocol-only."""

    def __init__(
        self,
        reader: Optional[BinaryIO] = None,
        writer: Optional[BinaryIO] = None,
    ) -> None:
        self._reader = sys.stdin.buffer if reader is None else reader
        self._writer = sys.stdout.buffer if writer is None else writer
        self._busy = Lock()
        self._stopped = False
        self._seq = 0

    def request(self, action: str) -> Any:
        if not isinstance(action, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,63}", action):
            raise PortError("INVALID_ACTION", False)
        if not self._busy.acquire(blocking=False):
            raise PortError("BUSY", False)
        try:
            if self._stopped or self._seq >= 1024:
                raise PortError("PORT_CLOSED", False)
            self._seq += 1
            # Re-open locally only after a validated reply. An interrupted
            # read, partial write or unexpected envelope retires this instance.
            self._stopped = True
            try:
                request = json.dumps({"n": self._seq, "action": action}).encode("ascii") + b"\n"
                if self._writer.write(request) != len(request):
                    raise ValueError("Partial write")
                self._writer.flush()
                row = self._reader.readline(65537)
                if len(row) > 65536 or not row.endswith(b"\n"):
                    raise ValueError("Missing complete reply")
                reply = json.loads(
                    row.decode("utf-8"),
                    object_pairs_hook=_unique,
                    parse_constant=_invalid,
                    parse_float=_finite,
                )
                if (
                    not isinstance(reply, dict)
                    or type(reply.get("n")) is not int
                    or reply["n"] != self._seq
                ):
                    raise ValueError("Unexpected reply")
                if reply.get("ok") is True and reply.keys() == {"n", "ok", "result"}:
                    self._stopped = False
                    return reply["result"]
                if (
                    reply.get("ok") is False
                    and reply.keys() == {"n", "ok", "error", "mayHaveExecuted"}
                    and reply["error"] in ("DENIED", "FAILED", "OUTCOME_UNKNOWN")
                    and reply["mayHaveExecuted"] is (reply["error"] == "OUTCOME_UNKNOWN")
                ):
                    self._stopped = reply["error"] != "DENIED"
                    raise PortError(reply["error"], reply["mayHaveExecuted"])
            except PortError:
                raise
            except (OSError, ValueError, RecursionError, TypeError):
                pass
            raise PortError("REPLY_LOST", True) from None
        finally:
            self._busy.release()
