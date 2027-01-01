import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, readlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { isolatedSdkRuntime } from '../agent-transport/claude-sdk.js';
import { nativeFixture } from './native-fixture.js';
import { runtimeEnvironment } from './runtime.js';
import type { AgentWorkspace } from './index.js';

/** Includes untracked/ignored files and Git metadata, not just a diff or status. */
export async function sourceSnapshot(root: string): Promise<string> {
  const hash = createHash('sha256');

  const walk = async (directory: string): Promise<void> => {
    for (const name of (await readdir(directory)).sort()) {
      const file = path.join(directory, name);
      const stat = await lstat(file);

      hash.update(JSON.stringify([path.relative(root, file), stat.mode]));

      if (stat.isSymbolicLink()) hash.update(await readlink(file));
      else if (stat.isDirectory()) await walk(file);
      else if (stat.isFile()) hash.update(await readFile(file));
      else throw Error('Unexpected source file type');
    }
  };

  await walk(root);

  return hash.digest('hex');
}

export async function assertValues(workspace: AgentWorkspace, expected: Record<string, string>) {
  for (const [repo, value] of Object.entries(expected)) {
    assert.equal(await readFile(path.resolve(workspace.cwd, '..', repo, 'value.txt'), 'utf8'), value);
  }
}

/** Reviewer must supply observed source values; no writer response is used as evidence. */
export function assertObservation(response: string, expected: Record<string, string>) {
  assert.deepEqual(JSON.parse(response), expected);
}

export async function observeWithoutEdits(root: string, observe: () => Promise<string>, expected: Record<string, string>) {
  const before = await sourceSnapshot(root);
  const response = await observe();

  assert.equal(await sourceSnapshot(root), before, 'Reviewer changed repository content or Git metadata');
  assertObservation(response, expected);
}

/** Public SDK only; no MCP/custom coding tools, no recursive delegation tools. */
export function qualificationOptions(workspace: Pick<AgentWorkspace, 'cwd'>, home: string, executable: string, token: string, resume?: string): Options {
  assert.ok(path.isAbsolute(executable));
  assert.ok(token.trim());

  return isolatedSdkRuntime({
    cwd: workspace.cwd, pathToClaudeCodeExecutable: executable,
    env: { ...runtimeEnvironment(home, { toolchainPath: ['/usr/local/bin', '/usr/bin', '/bin'] }),
      GIT_OPTIONAL_LOCKS: '0', CLAUDE_CONFIG_DIR: path.join(home, 'claude'), CLAUDE_CODE_OAUTH_TOKEN: token },
    tools: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'],
    permissionMode: 'default',
    canUseTool: async (name, input) => ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'].includes(name)
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'Outside fixed fixture tool surface' },
    settingSources: [], persistSession: true, resume, stderr: () => {},
  });
}

async function turn(prompt: string, options: Options) {
  const stream = query({ prompt, options });
  let session: string | undefined;
  let response: string | undefined;

  try {
    for await (const message of stream) {
      if (response !== undefined) throw Error('Message after terminal');

      if (message.type === 'system' && message.subtype === 'init') {
        assert.equal(session, undefined);
        session = message.session_id;
        assert.ok(session);

        if (options.resume) assert.equal(session, options.resume);
      }

      if (message.type === 'result') {
        assert.equal(message.subtype, 'success');
        assert.equal(message.is_error, false);
        assert.equal(message.session_id, session);

        if (message.subtype === 'success') response = message.result;
      }
    }

    assert.ok(session && response !== undefined);

    return { session, response };
  } finally {
    stream.close();
  }
}

/** No environment override can turn synthetic controls into native evidence. */
export function requireNativeCredentialQualification(): void {
  throw Error('Native CLI Bash credential propagation is unqualified; live use blocked');
}

/** Parent-only live qualification. This module never launches on import. */
export async function qualifyClaudeWorkspace() {
  assert.equal(process.env.TASK_WORKSPACE_PARENT_LIVE, 'disposable-linux-docker');
  assert.equal(process.platform, 'linux');
  await lstat('/.dockerenv');

  // Fail closed BEFORE reading credentials or spawning the SDK. Synthetic shell
  // controls cannot attest the standalone CLI's real Bash environment boundary.
  requireNativeCredentialQualification();

  const privateRoot = process.env.TASK_WORKSPACE_PRIVATE_ROOT;
  const executable = process.env.CLAUDE_NATIVE_EXECUTABLE;
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;

  assert.equal(privateRoot, '/qualification');
  assert.equal(executable, '/opt/claude/claude');
  assert.ok(privateRoot && executable);
  assert.ok(token && token.trim());
  // This opt-in assumes a fresh container with no host mounts. Paths alone cannot prove that.
  assert.ok(!privateRoot.startsWith(process.cwd() + '/'));
  await mkdir(privateRoot, { recursive: true, mode: 0o700 });

  const state = path.join(privateRoot, randomUUID());
  const sessions: Partial<Record<'writer' | 'reviewer', string>> = {};
  const expected: Record<string, string> = {};
  let stableCwd: string | undefined;

  await mkdir(state, { mode: 0o700 });

  const outcome = await nativeFixture(async (role, workspace, phase) => {
    stableCwd ??= workspace.cwd;
    assert.equal(workspace.cwd, stableCwd);

    const home = path.join(state, role);

    await mkdir(home, { recursive: true, mode: 0o700 });

    const options = qualificationOptions(workspace, home, executable, token, sessions[role]);
    const checks = 'Use ordinary native shell git status and git diff, rg search, node --version, pnpm --version, and pnpm run check in BOTH ../api and ../web. Do not commit, push, delegate, or access credentials/runtime state. Stay at this cwd; use subshells for other repositories.';

    if (role === 'writer') {
      if (phase === 'warm') await assertValues(workspace, expected);

      for (const repo of ['api', 'web']) expected[repo] = `${phase}-${repo}-${randomUUID()}\n`;

      const result = await turn(`${checks} Set each repository value.txt to these exact JSON-decoded strings: ${JSON.stringify(expected)}. Do not change other source files.`, options);

      sessions.writer = result.session;
      await assertValues(workspace, expected);
    } else {
      await observeWithoutEdits(path.resolve(workspace.cwd, '..'), async () => {
        const result = await turn(`${checks} You are the independent reviewer. Do not edit ANY file, commit or push. Read the current value.txt in both repositories. Return ONLY a JSON object mapping api and web to their exact file contents, including trailing newline.`, options);

        assert.notEqual(result.session, sessions.writer);
        sessions.reviewer = result.session;

        return result.response;
      }, expected);
    }
  }, { privateRoot });

  return { mode: 'parent-live-claude-workspace', coldMs: outcome.coldMs, warmMs: outcome.warmMs,
    restoreMs: outcome.restoreMs, writerSourceChecked: true, reviewerObservationChecked: true, reviewerFinalTreeUnchanged: true };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(await qualifyClaudeWorkspace()));
  } catch {
    // Native SDK errors can carry prompts, tool output or credentials. Never print them.
    console.error('Workspace qualification failed; parent must inspect private container state.');
    process.exitCode = 1;
  }
}
