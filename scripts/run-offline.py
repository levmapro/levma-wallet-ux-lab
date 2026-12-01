"""Run a test command with Linux seccomp network isolation."""

import ctypes
import errno
import os
import socket
import stat
import sys


SCMP_ACT_ALLOW = 0x7FFF0000
SCMP_ACT_ERRNO = 0x00050000
SCMP_CMP_NE = 1
SCMP_CMP_MASKED_EQ = 7
SOCKET_TYPE_MASK = 0xF  # Linux masks off flags such as SOCK_CLOEXEC.


class ArgumentComparison(ctypes.Structure):
    _fields_ = [
        ("arg", ctypes.c_uint),
        ("op", ctypes.c_int),
        ("datum_a", ctypes.c_uint64),
        ("datum_b", ctypes.c_uint64),
    ]


def check(result):
    if result < 0:
        raise OSError(-result, os.strerror(-result))


def install_filter():
    seccomp = ctypes.CDLL("libseccomp.so.2")
    seccomp.seccomp_init.argtypes = [ctypes.c_uint32]
    seccomp.seccomp_init.restype = ctypes.c_void_p
    seccomp.seccomp_release.argtypes = [ctypes.c_void_p]
    seccomp.seccomp_release.restype = None
    seccomp.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    seccomp.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int,
        ctypes.c_uint,
        ctypes.POINTER(ArgumentComparison),
    ]
    seccomp.seccomp_load.argtypes = [ctypes.c_void_p]

    context = seccomp.seccomp_init(SCMP_ACT_ALLOW)
    if not context:
        raise RuntimeError("could not initialize seccomp")

    def deny(name, comparison=None):
        syscall = seccomp.seccomp_syscall_resolve_name(name)
        check(
            seccomp.seccomp_rule_add_array(
                context,
                SCMP_ACT_ERRNO | errno.EPERM,
                syscall,
                int(comparison is not None),
                ctypes.byref(comparison) if comparison is not None else None,
            )
        )

    try:
        # Keep Unix stream and sequenced-packet IPC. Deny new outbound connections
        # to local brokers and Unix datagrams that can be sent without connect().
        for name in (b"socket", b"socketpair"):
            deny(name, ArgumentComparison(0, SCMP_CMP_NE, socket.AF_UNIX, 0))
            for kind in (socket.SOCK_DGRAM, socket.SOCK_RAW):
                deny(
                    name,
                    ArgumentComparison(1, SCMP_CMP_MASKED_EQ, SOCKET_TYPE_MASK, kind),
                )

        # Prevent alternate I/O paths and importing another process's descriptors.
        for name in (
            b"connect",
            b"io_uring_setup",
            b"io_uring_enter",
            b"io_uring_register",
            b"pidfd_getfd",
        ):
            deny(name)

        check(seccomp.seccomp_load(context))
    finally:
        seccomp.seccomp_release(context)


def close_inherited_descriptors():
    libc = ctypes.CDLL(None, use_errno=True)
    try:
        close_range = libc.close_range
    except AttributeError as error:
        raise RuntimeError("libc close_range is required") from error
    close_range.argtypes = [ctypes.c_uint, ctypes.c_uint, ctypes.c_int]
    close_range.restype = ctypes.c_int
    # UINT_MAX covers the descriptor table even if its limits were lowered.
    if close_range(3, ctypes.c_uint(-1).value, 0) != 0:
        error = ctypes.get_errno()
        raise OSError(error, f"close_range failed: {os.strerror(error)}")


def verify_descriptors_closed():
    # listdir closes its own directory descriptor before returning the names.
    for entry in os.listdir("/proc/self/fd"):
        fd = int(entry)
        if fd < 3:
            continue
        try:
            os.fstat(fd)
        except OSError as error:
            if error.errno != errno.EBADF:
                raise
        else:
            raise RuntimeError(f"descriptor {fd} is still open")


def main(command):
    if stat.S_ISSOCK(os.fstat(2).st_mode):
        sys.exit(1)  # A diagnostic would write to the rejected socket.
    if any(stat.S_ISSOCK(os.fstat(fd).st_mode) for fd in (0, 1)):
        raise RuntimeError("standard streams must not be sockets")
    if sys.platform != "linux" or not command:
        raise RuntimeError("a command and Linux with libseccomp are required")

    close_inherited_descriptors()
    install_filter()
    verify_descriptors_closed()
    os.execvp(command[0], command)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, RuntimeError) as error:
        sys.exit(f"Offline test launcher: {error}")
