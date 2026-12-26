"""Run with python3 -IB integrations/python/test_port.py from the source checkout."""
from io import BytesIO
from pathlib import Path
import sys
import unittest
import subprocess
from threading import Event, Thread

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

    def test_interrupt_retires_client_and_releases_lock(self):
        class Interrupted(BytesIO):
            def readline(self, limit):
                raise KeyboardInterrupt()

        output = BytesIO()
        client = AgentLanePort(Interrupted(), output)
        with self.assertRaises(KeyboardInterrupt):
            client.request("show")
        with self.assertRaisesRegex(PortError, "PORT_CLOSED"):
            client.request("show")
        self.assertEqual(len(output.getvalue().splitlines()), 1)

    def test_concurrent_call_never_writes_a_second_request(self):
        entered, finish = Event(), Event()

        class Delayed(BytesIO):
            def readline(self, limit):
                entered.set()
                if not finish.wait(2):
                    raise TimeoutError("Fixture reader timed out")
                return super().readline(limit)

        output = BytesIO()
        client = AgentLanePort(
            Delayed(b'{"n":1,"ok":true,"result":42}\n'), output
        )
        results = []
        failures = []

        def request():
            try:
                results.append(client.request("show"))
            except BaseException as error:
                failures.append(error)

        thread = Thread(target=request, daemon=True)
        thread.start()
        try:
            self.assertTrue(entered.wait(2), "Reader did not start")
            with self.assertRaises(PortError) as rejected:
                client.request("show")
            self.assertEqual(rejected.exception.code, "BUSY")
            self.assertFalse(rejected.exception.may_have_executed)
            self.assertEqual(len(output.getvalue().splitlines()), 1)
        finally:
            finish.set()
            thread.join(2)
        self.assertFalse(thread.is_alive())
        self.assertEqual(failures, [])
        self.assertEqual(results, [42])

    def test_default_binary_pipes_handle_eof_truncation_and_fragmented_unicode(self):
        source = Path(__file__).with_name("agentlane_port.py").read_text()
        program = source + '''
port = AgentLanePort()
try:
    result = port.request("show")
except PortError as error:
    assert sys.argv[1] == "lost"
    assert error.code == "REPLY_LOST" and error.may_have_executed
    try:
        port.request("show")
        raise AssertionError("Client reused")
    except PortError as stopped:
        assert stopped.code == "PORT_CLOSED"
else:
    assert sys.argv[1] == "success"
    assert result == "Café 東京"
'''
        for expected, response in [
            ("lost", b""),
            ("lost", b'{"n":1,"ok":true,"result":"unfinished"}'),
            ("success", '{"n":1,"ok":true,"result":"Café 東京"}\n'.encode("utf-8")),
        ]:
            with self.subTest(response=response):
                child = subprocess.Popen(
                    [sys.executable, "-IBS", "-c", program, expected],
                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                )
                try:
                    # The finite input fits in a pipe. Send one byte per write so
                    # UTF-8 characters may span separate reads in the child.
                    for byte in response:
                        child.stdin.write(bytes([byte]))
                        child.stdin.flush()
                    child.stdin.close()
                    child.stdin = None
                    output, errors = child.communicate(timeout=3)
                    self.assertEqual(child.returncode, 0, errors.decode("utf-8", "replace"))
                    self.assertEqual(output, b'{"n": 1, "action": "show"}\n')
                finally:
                    if child.poll() is None:
                        child.kill()
                    child.communicate(timeout=3)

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
