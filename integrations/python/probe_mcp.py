"""Optional official Python MCP SDK probe with a synthetic Unix-socket bridge.

Requires Python 3.10+ and the optional mcp==1.27.0 package in your own environment.
Run python -I integrations/python/probe_mcp.py --node /absolute/path/to/node.
For an explicitly prepared disposable browser, add --state-dir PATH --url URL.
The browser mode opens, observes and closes only its task tab. It sends no input.
The fixture mode checks local timeouts, explicit cancellation and lost action
acknowledgements without replay. A local SDK timeout alone does not cancel a
server action. Explicit MCP cancellation supplies no final action receipt.
No installation, Chrome configuration or account changes are performed.
"""
import argparse
import asyncio
import base64
from datetime import timedelta
import hashlib
import importlib.metadata
import json
from pathlib import Path
import shutil
import struct
import sys
import tempfile
import zlib
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
NAMES = {'lane_open', 'lane_screenshot', 'lane_click', 'lane_type', 'lane_key',
         'lane_scroll', 'lane_navigate', 'lane_close'}


def png():
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', 1100, 760, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress((b'\x00' + b'\xff' * 3300) * 760)) + chunk(b'IEND', b''))


async def probe(args):
    try:
        from mcp import ClientSession, StdioServerParameters, McpError
        from mcp.client.stdio import stdio_client
        from mcp.types import ClientNotification, CancelledNotification, CancelledNotificationParams
    except ImportError as error:
        raise SystemExit('Optional Python MCP SDK is unavailable or incomplete. Use a separate '
                         'environment with mcp==1.27.0 and its dependencies. Missing import: '
                         + str(error)) from None
    node = shutil.which(args.node)
    if not node:
        raise SystemExit('Supply an available Node.js executable with --node.')
    with tempfile.TemporaryDirectory(prefix='al-python-mcp-') as scratch:
        scratch = Path(scratch)
        state = Path(args.state_dir).resolve() if args.state_dir else scratch
        home = scratch / 'home'
        home.mkdir(mode=0o700)
        observed, connections = [], set()
        delayed = asyncio.Event()
        delayed_entered = asyncio.Event()
        cancellation_entered = asyncio.Event()
        cancellation_departed = asyncio.Event()
        image = png()
        server = None

        async def peer(reader, writer):
            connections.add(writer)
            try:
                while line := await reader.readline():
                    request = json.loads(line)
                    op = request['op']
                    observed.append(op)
                    if op == '__hello':
                        result = {'protocol': 2, 'collaboration': True}
                    elif op == 'open':
                        result = {'id': 'synthetic-task', 'width': 1100, 'height': 760}
                    elif op == 'screenshot':
                        result = {'data': base64.b64encode(image).decode(), 'mimeType': 'image/png',
                                  'frame': str(uuid4()),
                                  'width': 1100, 'height': 760}
                    elif op == 'click' and request['args']['x'] == 12:
                        cancellation_entered.set()
                        await reader.read()  # The server must close the pending transport on cancellation.
                        cancellation_departed.set()
                        return
                    elif op == 'click' and request['args']['x'] == 11:
                        delayed_entered.set()
                        await delayed.wait()
                        result = {'clicked': True}
                    elif op == 'click':
                        writer.close()  # Lost acknowledgement, deliberately no automatic replay.
                        return
                    elif op == 'status':
                        result = {'surface': None}
                    elif op == 'close':
                        result = {'closed': True}
                    else:
                        raise AssertionError('Unexpected bridge operation ' + op)
                    writer.write((json.dumps({'id': request['id'], 'result': result}) + '\n').encode())
                    await writer.drain()
            finally:
                writer.close()
                await writer.wait_closed()
                connections.discard(writer)

        if not args.state_dir:
            server = await asyncio.start_unix_server(peer, path=state / 'browser.sock')
        parameters = StdioServerParameters(command=node, args=[str(ROOT / 'src/mcp.js')], cwd=str(ROOT),
            env={'HOME': str(home), 'AGENTLANE_STATE_DIR': str(state)})
        try:
            class WireWriter:
                # Observe the public JSON-RPC request ID at the transport boundary
                # so the explicit cancellation notification targets that request.
                def __init__(self, stream):
                    self.stream = stream
                    self.request_id = None
                async def send(self, message):
                    wire = message.message.root
                    if getattr(wire, 'method', None) == 'tools/call':
                        self.request_id = wire.id
                    await self.stream.send(message)
                async def __aenter__(self):
                    await self.stream.__aenter__()
                    return self
                async def __aexit__(self, *args):
                    return await self.stream.__aexit__(*args)
            async with stdio_client(parameters) as streams:
                writer = WireWriter(streams[1])
                async with ClientSession(streams[0], writer) as session:
                    initialization = await session.initialize()
                    tools = (await session.list_tools()).tools
                    assert {tool.name for tool in tools} == NAMES
                    assert all(tool.inputSchema.get('additionalProperties') is False for tool in tools)
                    refused = await session.call_tool('lane_close', {'unexpected': True})
                    assert refused.isError
                    if server:
                        assert observed == []
                    opened = await session.call_tool('lane_open', {'url': args.url or 'https://fixture.invalid'})
                    assert not opened.isError
                    close_sent = False
                    try:
                        assert opened.structuredContent == json.loads(opened.content[0].text)
                        shot = await session.call_tool('lane_screenshot', {})
                        assert not shot.isError
                        images = [item for item in shot.content if item.type == 'image']
                        texts = [item for item in shot.content if item.type == 'text']
                        assert len(images) == len(texts) == 1
                        metadata = json.loads(texts[0].text)
                        pixels = base64.b64decode(images[0].data, validate=True)
                        assert images[0].mimeType == 'image/png' and pixels.startswith(b'\x89PNG\r\n\x1a\n')
                        assert hashlib.sha256(pixels).hexdigest() == metadata['sha256']
                        assert struct.unpack('!II', pixels[16:24]) == (metadata['width'], metadata['height'])
                        assert metadata['frame']
                        unknown = None
                        timeout_uncertain = None
                        if server:
                            try:
                                await session.call_tool('lane_click',
                                    {'frame': metadata['frame'], 'x': 11, 'y': 10},
                                    read_timeout_seconds=timedelta(milliseconds=100))
                                raise AssertionError('Expected local SDK timeout')
                            except McpError as error:
                                assert error.error.code == 408
                                timeout_uncertain = True
                            await asyncio.wait_for(delayed_entered.wait(), timeout=3)
                            assert observed.count('click') == 1
                            # The SDK timeout alone does not cancel the server action.
                            # Release the fixture response and reobserve, without replay.
                            delayed.set()
                            refreshed = await session.call_tool('lane_screenshot', {})
                            assert not refreshed.isError
                            metadata = json.loads(next(item.text for item in refreshed.content if item.type == 'text'))
                            pending = asyncio.create_task(session.call_tool('lane_click',
                                {'frame': metadata['frame'], 'x': 12, 'y': 10}))
                            await asyncio.wait_for(cancellation_entered.wait(), timeout=3)
                            await session.send_notification(ClientNotification(CancelledNotification(
                                params=CancelledNotificationParams(requestId=writer.request_id))))
                            await asyncio.wait_for(cancellation_departed.wait(), timeout=3)
                            # MCP cancellation suppresses a response. Retire the local
                            # awaiter and preserve uncertainty about dispatched input.
                            pending.cancel()
                            try:
                                await pending
                            except asyncio.CancelledError:
                                pass
                            else:
                                raise AssertionError('Cancelled request unexpectedly completed')
                            assert observed.count('click') == 2
                            status = await session.call_tool('lane_open', {'action': 'status'})
                            assert not status.isError
                            fresh = await session.call_tool('lane_screenshot', {})
                            assert not fresh.isError
                            metadata = json.loads(next(item.text for item in fresh.content if item.type == 'text'))
                            lost = await session.call_tool('lane_click', {'frame': metadata['frame'], 'x': 10, 'y': 10})
                            assert lost.isError
                            assert lost.structuredContent['code'] == 'OPERATION_OUTCOME_UNKNOWN'
                            assert lost.structuredContent['mayHaveExecuted'] is True
                            assert lost.structuredContent['retrySafe'] is False
                            unknown = True
                            status = await session.call_tool('lane_open', {'action': 'status'})
                            assert not status.isError
                            assert observed.count('click') == 3
                        close_sent = True
                        closed = await session.call_tool('lane_close', {})
                        assert not closed.isError
                    except BaseException:
                        # Closing has an effect too. Never repeat a close with an
                        # uncertain result, even while handling the original error.
                        if not close_sent:
                            try:
                                await asyncio.wait_for(session.call_tool('lane_close', {}), timeout=3)
                            except BaseException:
                                pass
                        raise
                    print(json.dumps({'python': sys.version.split()[0], 'mcp': importlib.metadata.version('mcp'),
                        'server': initialization.serverInfo.model_dump(), 'tools': len(tools),
                        'strictSchemas': True, 'structuredOpen': True, 'imageHash': True,
                        'schemaRefusal': True, 'unknownNotReplayed': unknown,
                        'localTimeoutUncertain': timeout_uncertain,
                        'explicitCancellationUncertain': True if server else None,
                        'mode': 'fixture' if server else 'disposable-browser'}))
        finally:
            if server:
                server.close()
                await server.wait_closed()
                for writer in list(connections):
                    writer.close()


def main():
    if not __debug__:
        raise SystemExit('Run the probe with assertions enabled (omit -O and -OO).')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--node', default='node')
    parser.add_argument('--state-dir', help='Explicit disposable browser bridge directory')
    parser.add_argument('--url', help='Approved fixture URL for disposable browser mode')
    args = parser.parse_args()
    if bool(args.state_dir) != bool(args.url):
        parser.error('--state-dir and --url must be supplied together')
    asyncio.run(asyncio.wait_for(probe(args), timeout=30))


if __name__ == '__main__':
    main()
