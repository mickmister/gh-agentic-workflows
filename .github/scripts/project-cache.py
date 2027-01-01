#!/usr/bin/env python3
"""Legacy Actions cache CLI; portable library is owned by workflow-runtime."""
import argparse
import importlib.util
import json
import os
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    'project_cache', Path(__file__).resolve().parents[2] / 'packages/workflow-runtime/legacy/project_cache.py')
cache = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cache)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('operation', choices=['restore', 'save'])
    parser.add_argument('--spec', required=True)
    parser.add_argument('--members', required=True)
    parser.add_argument('--cache-root', required=True)
    parser.add_argument('--receipt', required=True)
    parser.add_argument('--mode', default='normal', choices=['normal', 'rebuild', 'disabled'])
    parser.add_argument('--producer-stage', default='clean-init', choices=['clean-init'])
    args = parser.parse_args()
    definition = json.loads(Path(args.spec).read_text())
    members = json.loads(Path(args.members).read_text())
    class Offline:
        def get(self, *_args):
            raise cache.Unavailable()
        def put(self, *_args):
            raise cache.Unavailable()
    try:
        store = cache.S3()
    except cache.Unavailable:
        store = Offline()
    if args.operation == 'restore':
        result = cache.restore(definition, members, args.cache_root, store, args.mode)
        Path(args.receipt).parent.mkdir(parents=True, exist_ok=True)
        Path(args.receipt).write_text(json.dumps(result))
    else:
        result = cache.save(definition, members, args.cache_root, store, json.loads(Path(args.receipt).read_text()), args.producer_stage)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a') as output:
            for key in ('status', 'ready_seed', 'key', 'bytes', 'restore_ms', 'save_ms'):
                if key in result:
                    output.write(f'{key}={str(result[key]).lower()}\n')
            output.write(f'receipt={Path(args.receipt).resolve()}\n')
    print(json.dumps(result))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Do not print raw CLI/provider/config/source content.
        raise SystemExit('Cache specification/publication failed validation; no cache success claimed.')
