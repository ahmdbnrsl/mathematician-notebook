# Fixed adapter for the already reviewed source. Never import from the input directory.
import hashlib
import sys

if sys.implementation.name != 'cpython' or sys.version_info[:3] != (3, 13, 18) or sys.maxsize != 2**63 - 1:
    raise SystemExit('managed interpreter identity mismatch')
def open_source(path):
    if sys.argv[3] != 'stage':
        return open(path, 'rb')
    import _winapi
    import msvcrt
    import os
    # GENERIC_READ, allow existing owner write/delete handle, OPEN_EXISTING. The owner retains its deletion handle.
    handle = _winapi.CreateFile(path, 0x80000000, 7, 0, 3, 0, 0)
    return os.fdopen(msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY), 'rb')

with open_source(sys.argv[1]) as stream:
    source = stream.read(8193)
if len(source) > 8192 or hashlib.sha256(source).hexdigest() != sys.argv[2]:
    raise SystemExit('reviewed source mismatch')
sys.argv = ['<reviewed-unit>']
exec(compile(source.decode('utf-8'), '<reviewed-unit>', 'exec'), {'__name__': '__main__'})
