# Fixed adapter for the already reviewed source. Never import from the input directory.
import hashlib
import sys

if sys.implementation.name != 'cpython' or sys.version_info[:3] != (3, 13, 18) or sys.maxsize != 2**63 - 1:
    raise SystemExit('managed interpreter identity mismatch')
with open(sys.argv[1], 'rb') as stream:
    source = stream.read(8193)
if len(source) > 8192 or hashlib.sha256(source).hexdigest() != sys.argv[2]:
    raise SystemExit('reviewed source mismatch')
sys.argv = ['<reviewed-unit>']
exec(compile(source.decode('utf-8'), '<reviewed-unit>', 'exec'), {'__name__': '__main__'})
