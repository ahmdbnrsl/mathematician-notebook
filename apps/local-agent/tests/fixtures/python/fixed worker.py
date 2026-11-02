import json
import struct
import sys
import time
import os
from pathlib import Path

assert sys.implementation.name == "cpython"
assert sys.version_info[:3] == (3, 13, 18)
assert struct.calcsize("P") == 8
assert sys.flags.isolated and sys.flags.no_site and sys.flags.dont_write_bytecode
expected = Path(__file__).resolve().parents[3] / 'target/python-managed/cpython-3.13.18-windows-x86_64-none/python.exe'
assert Path(sys.executable).resolve() == expected.resolve()
assert set(k.upper() for k in os.environ) <= {'SYSTEMROOT'}
mode = sys.argv[1]
print(json.dumps({"version": 1, "event": "ready", "implementation": "cpython", "python": "3.13.18", "bits": 64, "pid": os.getpid()}), flush=True)
if mode == "identity":
    pass
elif mode == "math":
    print(json.dumps({"version": 1, "event": "result", "type": "scalar.int", "value": sum(k*k for k in range(1, 11))}))
elif mode == "sleep":
    time.sleep(60)
elif mode == "cooperative":
    sys.stdin.buffer.read(1)
elif mode == "malformed":
    print('{"version":1,"event":"result","value":385,"value":386}')
elif mode == "flood":
    sys.stdout.buffer.write(b'x' * 131072)
elif mode == "failure":
    # A valid-looking result must not override the unsuccessful process exit.
    print(json.dumps({"version": 1, "event": "result", "type": "scalar.int", "value": 385}))
    sys.stderr.write("fixed fixture failure\n")
    sys.exit(7)
elif mode in ('tree', 'root-exit', 'leaf'):
    if mode != 'leaf':
        import subprocess
        # Leaf never consumes input. A pending parent read on a shared Windows
        # stdin pipe can block child stdio initialization; give leaf its own NUL.
        child = subprocess.Popen([sys.executable, '-I', '-S', '-B', '-u', str(Path(__file__).resolve()), 'leaf'], stdin=subprocess.DEVNULL, stdout=sys.stdout, stderr=sys.stderr, close_fds=True, creationflags=subprocess.CREATE_NO_WINDOW)
    if mode == 'root-exit':
        sys.stdin.buffer.read(1)
    else:
        end = time.monotonic() + 60
        while time.monotonic() < end:
            if mode == 'tree' and child.poll() is not None:
                raise RuntimeError(f'fixed descendant exited before cancellation: {child.returncode}')
            time.sleep(0.01)
else:
    sys.exit(64)
