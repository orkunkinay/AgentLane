"""Run with python3 -IB integrations/python/test_port.py from the source checkout."""
from io import BytesIO
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from agentlane_port import AgentLanePort, PortError


class PortTest(unittest.TestCase):
    def test_calls(self):
        pipe = BytesIO()
        client = AgentLanePort(
            BytesIO(
                b'{"ok":false,"n":1,"error":"DENIED","mayHaveExecuted":false}\n'
                b'{"n":2,"ok":true,"result":{"venue":"North Hall"}}\n'
            ),
            pipe,
        )
        with self.assertRaises(PortError) as rejected:
            client.request("other")
        self.assertFalse(rejected.exception.may_have_executed)
        self.assertEqual(client.request("read"), {"venue": "North Hall"})
        self.assertEqual(
            pipe.getvalue(),
            b'{"n": 1, "action": "other"}\n{"n": 2, "action": "read"}\n',
        )

    def test_no_retry_or_reply_leakage(self):
        for data in [
            b"",
            b'{"ok":true,"n":1,"result":"PRIVATE"}',
            b'{"n":1,"ok":true,"result":"PRIVATE","extra":true}\n',
            b'{"n":true,"ok":true,"result":0}\n',
            b'{"n":2,"ok":true,"result":0}\n',
            b'{"n":1,"n":1,"ok":true,"result":0}\n',
            b'{"n":1,"ok":true,"result":NaN}\n',
            b'{"n":1,"ok":true,"result":1e400}\n',
            b'{"n":1,"ok":false,"error":"PRIVATE","mayHaveExecuted":true}\n',
            b'{"n":1,"ok":false,"error":"OUTCOME_UNKNOWN","mayHaveExecuted":true}\n',
            b'x' * 65536 + b'\n',
            b'\xff\n',
        ]:
            output = BytesIO()
            client = AgentLanePort(BytesIO(data), output)
            with self.assertRaises(PortError) as lost:
                client.request("show")
            self.assertTrue(lost.exception.may_have_executed)
            self.assertNotIn("PRIVATE", str(lost.exception))
            with self.assertRaisesRegex(PortError, "PORT_CLOSED"):
                client.request("show")
            self.assertEqual(len(output.getvalue().splitlines()), 1)

    def test_bad_names_and_partial_writes(self):
        class Short(BytesIO):
            def write(self, data):
                return super().write(data[:2])

        output = Short()
        client = AgentLanePort(BytesIO(), output)
        for name in ["", "abc\n", "123", "x" * 65, "x.y", "$", "https://private.example"]:
            with self.assertRaisesRegex(PortError, "INVALID_ACTION"):
                client.request(name)
        self.assertEqual(output.getvalue(), b"")
        with self.assertRaisesRegex(PortError, "REPLY_LOST"):
            client.request("show")
        with self.assertRaisesRegex(PortError, "PORT_CLOSED"):
            client.request("show")


if __name__ == "__main__":
    unittest.main()
