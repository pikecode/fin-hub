#!/usr/bin/env python3
"""Reject oversized or recursively rebuilt admin runtime images before release."""
import json
import subprocess
import sys


def validate(size, history):
    errors = []
    if size > 2 * 1024**3:
        errors.append('runtime image exceeds 2 GiB; rebuild from the repository multi-stage Dockerfile')
    builds = sum('pnpm' in row.get('CreatedBy', '') and 'build' in row.get('CreatedBy', '')
                 for row in history)
    if builds:
        errors.append('runtime retains pnpm build history; do not inherit a previous application/build image')
    return errors


def main():
    if len(sys.argv) != 2:
        sys.exit('Usage: scripts/check-admin-image.py IMAGE')
    image = sys.argv[1]
    try:
        info = json.loads(subprocess.check_output(['docker', 'image', 'inspect', image], text=True))[0]
        raw = subprocess.check_output(['docker', 'history', '--no-trunc', '--format', '{{json .}}', image], text=True)
        errors = validate(info['Size'], [json.loads(line) for line in raw.splitlines()])
    except (subprocess.CalledProcessError, ValueError, KeyError) as exc:
        sys.exit('Image validation failed: ' + type(exc).__name__)
    if errors:
        sys.exit('Rejected admin image: ' + '; '.join(errors))
    print('Admin runtime image validated: %.1f MiB' % (info['Size'] / 1024**2))


if __name__ == '__main__':
    main()
