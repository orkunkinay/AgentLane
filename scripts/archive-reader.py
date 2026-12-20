"""Read bounded regular ZIP members with Python's standard library, without extraction."""
import os
import resource
import stat
import struct
import sys
import zipfile

MEMBER_LIMIT = 16 * 1024 * 1024
TOTAL_LIMIT = 128 * 1024 * 1024


def valid_name(name):
    return (
        bool(name)
        and not name.startswith(("/", "-"))
        and not (len(name) >= 2 and name[0].isalpha() and name[1] == ":")
        and not any(char in name for char in "\\?*[]")
        and not any(ord(char) < 32 or ord(char) == 127 for char in name)
        and all(part not in ("", ".", "..") for part in name.split("/"))
    )


def main():
    # Limits apply only to this verifier child and do not alter the operator's process.
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_AS, (384 * 1024 * 1024, 384 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_CPU, (15, 15))
    descriptor = os.open(sys.argv[1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as source:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size > 16 * 1024 * 1024:
            raise ValueError()
        with zipfile.ZipFile(source) as archive:
            members = archive.infolist()
            if not 1 <= len(members) <= 4096:
                raise ValueError()
            names = set()
            total = 0
            name_bytes = 0
            for member in members:
                name = member.filename
                encoded = name.encode("utf-8")
                mode = stat.S_IFMT(member.external_attr >> 16)
                if (
                    name != member.orig_filename
                    or not valid_name(name)
                    or name in names
                    or len(encoded) > 4096
                    or mode not in (0, stat.S_IFREG)
                    or member.is_dir()
                    or member.external_attr & 0x10
                    or member.flag_bits & 1
                    or member.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                    or not 0 <= member.file_size <= MEMBER_LIMIT
                ):
                    raise ValueError()
                names.add(name)
                total += member.file_size
                name_bytes += len(encoded)
                if total > TOTAL_LIMIT or name_bytes > 1024 * 1024:
                    raise ValueError()
            output = sys.stdout.buffer
            for member in members:
                encoded = member.filename.encode("utf-8")
                # This is an internal pipe frame, not a parser for ZIP bytes.
                output.write(struct.pack(">II", len(encoded), member.file_size))
                output.write(encoded)
                count = 0
                with archive.open(member, "r") as content:
                    while True:
                        chunk = content.read(64 * 1024)
                        if not chunk:
                            break
                        count += len(chunk)
                        if count > member.file_size or count > MEMBER_LIMIT:
                            raise ValueError()
                        output.write(chunk)
                if count != member.file_size:
                    raise ValueError()
            after = os.fstat(source.fileno())
            if (before.st_size, before.st_mtime_ns, before.st_ino) != (
                after.st_size, after.st_mtime_ns, after.st_ino
            ):
                raise ValueError()
            output.write(struct.pack(">II", 0, 0))
            output.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        # Never echo ZIP names, payloads, passwords, or parser exception contents.
        sys.stderr.write("ARCHIVE_READ_FAILED\n")
        sys.exit(1)
