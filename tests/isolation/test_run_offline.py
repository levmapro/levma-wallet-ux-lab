"""Regression tests for the Linux browser test launcher."""

from contextlib import contextmanager
from pathlib import Path
import resource
import socket
import subprocess
import sys
import tempfile
import unittest


LAUNCHER = Path(__file__).resolve().parents[2] / "scripts" / "run-offline.py"
PYTHON = sys.executable
PAYLOAD = b"descriptor-control"
TIMEOUT = 10

# Duplicate the socket in a child before lowering its limits, leaving the
# test runner's descriptors and limits alone.
PREPARE_SOCKET = """
import os, resource, sys

source, fd, soft, hard = map(int, sys.argv[1:5])
os.dup2(source, fd)
if source != fd:
    os.close(source)
resource.setrlimit(resource.RLIMIT_NOFILE, (soft, hard))
os.execv(sys.executable, [sys.executable, *sys.argv[5:]])
"""

WRITE_TO_SOCKET = """
import errno, os, sys

fd = int(sys.argv[1])
try:
    os.write(fd, sys.argv[2].encode("ascii"))
except OSError as error:
    if error.errno != errno.EBADF:
        raise
    print("descriptor closed")
else:
    print("descriptor open")
"""

INJECT_FAILURE = """
import ctypes, errno, os, runpy, sys
from types import SimpleNamespace
from unittest.mock import Mock, patch

mode = sys.argv[1]
sys.argv = sys.argv[2:]
def fail_close_range(*args):
    ctypes.set_errno(errno.EPERM)
    return -1

if mode == "listdir":
    error = PermissionError(errno.EACCES, "cannot inspect open descriptors")
    with patch.object(os, "listdir", side_effect=error):
        runpy.run_path(sys.argv[0], run_name="__main__")
else:
    original_cdll = ctypes.CDLL
    close_range = Mock(side_effect=fail_close_range) if mode == "close" else Mock(return_value=0)
    def substitute_libc(name, **kwargs):
        if name is None:
            if mode == "missing":
                return SimpleNamespace()
            return SimpleNamespace(close_range=close_range)
        return original_cdll(name, **kwargs)

    with patch.object(ctypes, "CDLL", side_effect=substitute_libc):
        runpy.run_path(sys.argv[0], run_name="__main__")
"""


@contextmanager
def connected_tcp_pair():
    with socket.create_server(("127.0.0.1", 0)) as server:
        server.settimeout(TIMEOUT)
        with socket.create_connection(server.getsockname(), timeout=TIMEOUT) as client:
            conn, _ = server.accept()
            with conn as peer:
                peer.settimeout(TIMEOUT)
                yield client, peer


class OfflineLauncherTests(unittest.TestCase):
    def assert_inherited_socket_closed(self, fd, *, hard=None):
        soft = 64
        _, original_hard = resource.getrlimit(resource.RLIMIT_NOFILE)
        if original_hard != resource.RLIM_INFINITY and original_hard < max(fd + 1, soft):
            self.skipTest("initial hard limit cannot allocate the test descriptor")
        if hard is None:
            hard = original_hard

        for isolated in (False, True):
            with self.subTest(isolated=isolated), connected_tcp_pair() as (client, peer):
                command = ["-c", WRITE_TO_SOCKET, str(fd), PAYLOAD.decode("ascii")]
                if isolated:
                    command = [str(LAUNCHER), PYTHON, *command]
                result = subprocess.run(
                    [
                        PYTHON, "-c", PREPARE_SOCKET, str(client.fileno()),
                        str(fd), str(soft), str(hard), *command,
                    ],
                    pass_fds=(client.fileno(),),
                    capture_output=True,
                    timeout=TIMEOUT,
                )
                client.close()
                with peer.makefile("rb") as received:
                    self.assertEqual(received.read(), b"" if isolated else PAYLOAD)
                self.assertEqual(result.returncode, 0, result.stderr)
                expected = b"descriptor closed" if isolated else b"descriptor open"
                self.assertEqual(result.stdout.strip(), expected)

    def test_a_inherited_tcp_below_soft_limit(self):
        self.assert_inherited_socket_closed(16)

    def test_b_inherited_tcp_above_soft_limit(self):
        self.assert_inherited_socket_closed(128)

    def test_c_inherited_tcp_above_hard_limit(self):
        self.assert_inherited_socket_closed(128, hard=64)

    def test_missing_command_sends_nothing_to_socket_stderr(self):
        with connected_tcp_pair() as (client, peer):
            result = subprocess.run(
                [PYTHON, str(LAUNCHER)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=client,
                timeout=TIMEOUT,
            )
            client.close()
            with peer.makefile("rb") as received:
                self.assertEqual(received.read(), b"")
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, b"")

    def test_missing_command_reports_usage_to_normal_stderr(self):
        result = subprocess.run(
            [PYTHON, str(LAUNCHER)],
            input=b"",
            capture_output=True,
            timeout=TIMEOUT,
        )
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, b"")
        self.assertEqual(
            result.stderr,
            b"Offline test launcher: a command and Linux with libseccomp are required\n",
        )

    def test_d_rejects_tcp_sockets_as_standard_streams(self):
        with tempfile.TemporaryDirectory() as directory:
            marker = Path(directory) / "target-ran"
            for stream in ("stdin", "stdout", "stderr"):
                with self.subTest(stream=stream), connected_tcp_pair() as (client, peer):
                    streams = dict.fromkeys(("stdin", "stdout", "stderr"), subprocess.PIPE)
                    streams[stream] = client
                    result = subprocess.run(
                        [
                            PYTHON, str(LAUNCHER), PYTHON, "-c",
                            "from pathlib import Path; import sys; Path(sys.argv[1]).touch()",
                            str(marker),
                        ],
                        **streams,
                        timeout=TIMEOUT,
                    )
                    client.close()
                    with peer.makefile("rb") as received:
                        self.assertEqual(received.read(), b"")
                    self.assertEqual(result.returncode, 1)
                    self.assertFalse(marker.exists())
                    if stream != "stderr":
                        self.assertEqual(
                            result.stderr,
                            b"Offline test launcher: standard streams must not be sockets\n",
                        )

    def test_e_preserves_standard_streams_and_new_ipc(self):
        probe = """
import os, socket, sys

assert sys.stdin.buffer.read() == b"stdin"
left, right = socket.socketpair(socket.AF_UNIX, socket.SOCK_SEQPACKET)
with left, right:
    left.sendall(b"unix ipc")
    assert right.recv(16) == b"unix ipc"
reader, writer = os.pipe()
try:
    os.write(writer, b"pipe")
    assert os.read(reader, 16) == b"pipe"
finally:
    os.close(reader)
    os.close(writer)
print("stdout")
print("stderr", file=sys.stderr)
sys.exit(37)
"""
        result = subprocess.run(
            [PYTHON, str(LAUNCHER), PYTHON, "-c", probe],
            input=b"stdin",
            capture_output=True,
            timeout=TIMEOUT,
        )
        self.assertEqual(result.returncode, 37, result.stderr)
        self.assertEqual(result.stdout, b"stdout\n")
        self.assertEqual(result.stderr, b"stderr\n")

    def test_f_cleanup_and_verification_fail_closed(self):
        for mode, diagnostic in (
            ("missing", b"libc close_range is required"),
            ("close", b"close_range failed"),
            ("listdir", b"cannot inspect open descriptors"),
            ("leak", b"is still open"),
        ):
            with self.subTest(mode=mode), connected_tcp_pair() as (client, peer):
                result = subprocess.run(
                    [
                        PYTHON, "-c", INJECT_FAILURE, mode, str(LAUNCHER), PYTHON, "-c",
                        WRITE_TO_SOCKET, str(client.fileno()), PAYLOAD.decode("ascii"),
                    ],
                    pass_fds=(client.fileno(),),
                    capture_output=True,
                    timeout=TIMEOUT,
                )
                client.close()
                with peer.makefile("rb") as received:
                    self.assertEqual(received.read(), b"")
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(result.stdout, b"")
                self.assertIn(diagnostic, result.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=2)
