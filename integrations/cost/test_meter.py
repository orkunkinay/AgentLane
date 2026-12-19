"""Exercise real SDK receipts and the pinned catalog without network access."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

HERE = Path(__file__).resolve().parent
# Fail this test if the calculator even opens a socket. Use a child process so
# this audit hook cannot affect the SDK, other tests or a user's application.
ENTRY = """
import runpy, sys
def offline(event, args):
    if event.startswith('socket.'):
        raise AssertionError('unexpected socket')
sys.addaudithook(offline)
runpy.run_path(sys.argv.pop(1),run_name='__main__')
"""


class Meter(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        lines = subprocess.check_output(["node", HERE / "fixture.mjs"], cwd=HERE.parents[1])
        cls.rows = [json.loads(line) for line in lines.splitlines()]
        # Pin the pricing date so scheduled catalog changes cannot alter expectations.
        for row in cls.rows:
            row["startedAt"] = "2026-12-19T21:00:00.000Z"

    def meter(self, rows, calls=2, verified=1, code=0):
        stream = "".join((r if isinstance(r, str) else json.dumps(r)) + "\n" for r in rows)
        proc = subprocess.run(
            [sys.executable, "-IB", "-c", ENTRY, HERE / "estimate.py",
             "--calls", str(calls), "--verified", str(verified)],
            text=True, capture_output=True, input=stream, timeout=20,
        )
        self.assertEqual(proc.returncode, code, proc.stderr)
        self.assertNotIn("PRIVATE", proc.stdout + proc.stderr)
        if code == 1:
            self.assertFalse(proc.stdout)
            self.assertIn("No estimate", proc.stderr)
            return
        return json.loads(proc.stdout)

    def test_prices_retry_and_fallback_once(self):
        result = self.meter(self.rows)
        self.assertEqual(result["estimateUSD"], "0.000166975")
        self.assertEqual(result["estimatePerVerifiedTaskUSD"], result["estimateUSD"])
        self.assertEqual(result["pricedCalls"], 2)
        self.assertIsNone(self.meter(self.rows, verified=0)["estimatePerVerifiedTaskUSD"])
        self.assertEqual(self.meter([], calls=0)["estimateUSD"], "0")

    def test_incomplete_records_cannot_appear_free(self):
        a, b = self.rows
        for rows, field in [
            ([a], "missingReceipts"),
            ([a, dict(b, pricing=None, usage=None)], "unknownUsage"),
            ([a, dict(b, model="PRIVATE_UNRECOGNIZED")], "unpricedUsage"),
            ([a, dict(b, pricing=None)], "unpricedUsage"),
        ]:
            result = self.meter(rows, code=2)
            self.assertEqual(result[field], 1)
            self.assertEqual(result["pricedSubtotalUSD"], "0.000018325")
            self.assertIsNone(result["estimateUSD"])
            self.assertIsNone(result["estimatePerVerifiedTaskUSD"])

    def test_rejects_reordering_duplicate_keys_extra_fields_and_inconsistent_counts(self):
        a, b = self.rows
        for rows in [
            [a, a], [b, a], [dict(a, raw="PRIVATE"), b],
            [dict(a, call=True), b], ['{"call":1,"call":"PRIVATE"}'],
            [dict(a, pricing=dict(a["pricing"], cached_input_tokens=4)), b],
            ["PRIVATE" * 800],
        ]:
            self.meter(rows, code=1)


if __name__ == "__main__":
    unittest.main()
