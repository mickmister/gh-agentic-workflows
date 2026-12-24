// Validation only: pinned local Spec Kit APIs, no run/dispatch or credentials.
import { mkdtemp, mkdir, writeFile, rm, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Ajv } from 'ajv';
import { parse } from 'yaml';
import type { NativeValidator } from '../../workflow-tools/src/remote-authoring.ts';

const exec = promisify(execFile);
// Minimal bridge into the pinned third-party API. No first-party scheduler or
// Python installation fallback. Never call execute(), run(), or step dispatch.
// engine.validate checks syntax, but intentionally does not bind dependencies:
// use the same composition boundary as the engine to check those interfaces too.
const validationApi = `
import json, sys
from pathlib import Path
from specify_cli.workflows.engine import WorkflowEngine
from specify_cli.workflows.base import StepContext
from specify_cli.workflows.composition import resolve_target, bind_inputs
try:
    engine = WorkflowEngine(Path.cwd())
    definition = engine.load_workflow(Path(sys.argv[1]))
    errors = engine.validate(definition)
    if errors:
        raise ValueError('; '.join(errors))
    context = StepContext(inputs={name: 'validation-only' for name in definition.inputs})
    for step in definition.steps:
        if step.get('type') != 'workflow' or step.get('workflow') != 'agent-invocation':
            raise ValueError('Unsupported validation dependency')
        dependency = resolve_target(Path.cwd(), step['workflow'], (definition.id,))
        bind_inputs(engine, dependency, step, context)
    print(json.dumps({'valid': True}))
except FileNotFoundError:
    print(json.dumps({'valid': False, 'code': 'missing-definition', 'diagnostic': 'Native definition is missing'}))
except ValueError as error:
    print(json.dumps({'valid': False, 'code': 'invalid-native', 'diagnostic': str(error)}))
`;

export const validateRemoteDraft: NativeValidator = async (bundle, signal) => {
  // The pinned loader treats a nonexistent YAML path as a workflow ID and
  // raises ValueError, not FileNotFoundError. Require exact bundle membership
  // before materialization/lookup; never reinterpret an absent definition as ID.
  if (!bundle.files.some(item => item.path === bundle.definition)) {
    throw Error('Pinned Spec Kit missing-definition: Native definition is missing');
  }

  // Result schemas are interpreted by the runtime, not Spec Kit. Check the
  // exact immutable resources with execution's JSON/Ajv semantics before any
  // caller can use this validation as a publication precondition.
  const graph = parse(bundle.files.find(item => item.path === bundle.definition)!.text);

  for (const step of graph.steps ?? []) {
    const ref = step.input?.result_schema_ref;

    if (ref === undefined || ref === '') continue; // schema remains optional

    if (typeof ref !== 'string') throw Error('Invalid managed schema reference');

    const resource = bundle.files.find(item => item.path === ref);

    if (!resource) throw Error('Missing managed result schema');

    try { new Ajv({ strict: true, allErrors: true }).compile(JSON.parse(resource.text)); }
    catch { throw Error('Invalid managed result schema: JSON parsing or strict compilation failed'); }
  }

  const root = await mkdtemp(join(tmpdir(), 'workflow-validation-'));
  const cli = fileURLToPath(new URL('../../../toolchains/spec-kit/.venv/bin/specify', import.meta.url));
  const python = fileURLToPath(new URL('../../../toolchains/spec-kit/.venv/bin/python', import.meta.url));
  const dependency = fileURLToPath(new URL('../resources/spec-kit/agent-invocation', import.meta.url));

  try {
    if (!(await lstat(cli)).isFile()) throw Error('Pinned Spec Kit preparation required');

    await mkdir(join(root, '.specify/workflows'), { recursive: true, mode: 0o700 });

    for (const item of bundle.files) {
      if (!/^agent-workflows\/[A-Za-z0-9_/-]+(?:\.[A-Za-z0-9_-]+)*$/.test(item.path) || item.path.split('/').some(part => part === '..')) throw Error('Invalid native resource path');

      await mkdir(dirname(join(root, item.path)), { recursive: true, mode: 0o700 });
      await writeFile(join(root, item.path), item.text, { mode: 0o600, flag: 'wx' });
    }

    const options = { cwd: root, env: { PATH: process.env.PATH, HOME: root, LANG: 'C.UTF-8' }, signal,
      maxBuffer: Infinity };

    await exec(cli, ['workflow', 'add', dependency, '--dev'], options);
    const { stdout } = await exec(python, ['-I', '-c', validationApi, join(root, bundle.definition)], options);
    const result = JSON.parse(stdout);

    if (result.valid !== true) throw Error(`Pinned Spec Kit ${result.code}: ${result.diagnostic}`);
  } finally { await rm(root, { recursive: true, force: true }); }
};
