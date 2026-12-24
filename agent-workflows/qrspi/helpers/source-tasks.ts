import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { localGit, sourceDirectory, type Member } from "../../../packages/workflow-runtime/src/workspace-files.ts";
import type { GitHub } from "../../../.github/integrations/workflows/github.ts";

export type Task = { id: string; member: string; base: string; branch: string; commit?: string };

export function taskId(value: string) { assert(/^[a-z0-9][a-z0-9-]{0,59}$/.test(value), "Invalid task identity");

  return value; }

import { readable } from "../../../packages/workflow-runtime/src/source-files.ts";

export class Sources {
  tasks: Task[];
  readonly root: string; readonly home: string; readonly members: Member[]; readonly github: GitHub;
  readonly writable: boolean; readonly process: string;
  constructor(root: string, home: string, members: Member[], github: GitHub,
    writable: boolean, process: string, prior: Task[] = []) {
    this.root = root; this.home = home; this.members = members; this.github = github; this.writable = writable; this.process = process;
    this.tasks = [...prior];
  }
  directory(task: Task) { return join(this.home, "tasks", taskId(task.id)); }
  async create(id: string, member: string, base?: string) {
    taskId(id); assert(!this.tasks.some(t => t.id === id), "Task already exists; inspect instead of recreating");
    const source = sourceDirectory(this.root, this.members, member);
    const pin = base ?? this.members.find(m => m.path === member)!.commit;

    assert(/^[a-f0-9]{40}$/.test(pin), "Task base must be an exact commit");
    const task = { id, member, base: pin, branch: `agentic/${this.process}/${id}` };

    await mkdir(join(this.home, "tasks"), { recursive: true });
    localGit(source, ["worktree", "add", "--quiet", "-b", task.branch, this.directory(task), pin]);
    this.tasks.push(task);

    return task;
  }
  get(id: string) { const task = this.tasks.find(t => t.id === id);

    assert(task, "Unknown source task");

    return task; }
  async restore() {
    for (const task of this.tasks) {
      taskId(task.id);
      const member = this.members.find(m => m.path === task.member);

      assert(member, "Restored task member missing");
      const directory = sourceDirectory(this.root, this.members, task.member);

      assert(task.branch === `agentic/${this.process}/${task.id}` && /^[a-f0-9]{40}$/.test(task.base), "Invalid restored task binding");

      if (task.commit) {
        assert(/^[a-f0-9]{40}$/.test(task.commit), "Invalid restored candidate");
        await this.github.git(directory, ["fetch", "--quiet", "origin", task.commit], member.repository);
      }

      await mkdir(join(this.home, "tasks"), { recursive: true });
      localGit(directory, ["worktree", "add", "--quiet", "-b", task.branch, this.directory(task), task.commit ?? task.base]);
    }
  }
  async call(args: any, signal?: AbortSignal) {
    if (args.operation === "members") return this.members;

    if (args.operation === "tasks") return this.tasks;

    if (args.operation === "create") return this.create(args.id, args.member, args.base);

    if (args.operation === "head") {
      const member = this.members.find(m => m.path === args.member);

      assert(member, "Unknown workspace member");
      const source = sourceDirectory(this.root, this.members, member.path);

      await this.github.git(source, ["fetch", "--quiet", "origin", member.branch], member.repository);

      return { repository: member.repository, branch: member.branch, commit: localGit(source, ["rev-parse", "FETCH_HEAD"]) };
    }

    const task = this.get(args.task), directory = this.directory(task);
    const member = this.members.find(m => m.path === task.member)!;

    if (args.operation === "status") return { task, status: localGit(directory, ["status", "--porcelain"]), head: localGit(directory, ["rev-parse", "HEAD"]) };

    assert(this.writable, "Source publication requires explicit caller authorization");

    if (args.operation === "commit" || args.operation === "publish") {
      if (args.operation === "commit") {
        assert(Array.isArray(args.paths) && args.paths.length > 0 && args.paths.length <= 100, "Commit requires explicit paths");
        for (const path of args.paths) readable(directory, path);
        assert(typeof args.message === "string" && args.message.length > 0 && args.message.length <= 1000, "Invalid commit message");
        localGit(directory, ["add", "--", ...args.paths]);
        const staged = localGit(directory, ["diff", "--cached", "--name-only", "-z"]).split("\0").filter(Boolean);

        assert(staged.length > 0 && staged.every(path => args.paths.includes(path)), "Index includes paths outside the explicit commit selection");
        localGit(directory, ["-c", "user.name=Workspace Agent", "-c", "user.email=agent@users.noreply.github.com", "commit", "-m", args.message]);
      } else assert(/^[a-f0-9]{40}$/.test(args.expectedCommit) && localGit(directory, ["rev-parse", "HEAD"]) === args.expectedCommit &&
        !localGit(directory, ["status", "--porcelain"]), "Publish requires an exact clean verified candidate");

      const commit = localGit(directory, ["rev-parse", "HEAD"]);

      localGit(directory, ["merge-base", "--is-ancestor", task.base, commit]);
      const remoteUrl = `https://github.com/${member.repository}.git`;

      await this.github.git(directory, ["push", remoteUrl, `${commit}:refs/heads/${task.branch}`], member.repository, true, signal);
      const remote = await this.github.git(directory, ["ls-remote", remoteUrl, `refs/heads/${task.branch}`], member.repository, false, signal);

      assert(remote.split(/\s/)[0] === commit, "Candidate publication readback mismatch");
      task.commit = commit;

      return { task, published: true };
    }

    assert(args.operation === "integrate" && task.commit && args.expectedHead, "Integration needs a published candidate and explicit observed branch head");
    const source = sourceDirectory(this.root, this.members, task.member);

    await this.github.git(source, ["fetch", "--quiet", "origin", member.branch], member.repository);
    const actual = localGit(source, ["rev-parse", "FETCH_HEAD"]);

    assert(actual === args.expectedHead, "Integration branch advanced; return to orchestrator");
    assert(localGit(directory, ["rev-parse", "HEAD"]) === task.commit && !localGit(directory, ["status", "--porcelain"]), "Candidate changed since publication");
    // Integrate only an already-tested candidate which includes the exact current
    // branch head. A merge/rebase requiring new verification is agent work first.
    localGit(directory, ["merge-base", "--is-ancestor", actual, task.commit]);
    await this.github.git(directory, ["push", "origin", `${task.commit}:${member.branch}`], member.repository, true);
    const remote = await this.github.git(directory, ["ls-remote", "origin", member.branch], member.repository);

    assert(remote.split(/\s/)[0] === task.commit, "Integration readback mismatch; reconcile effects");
    member.commit = task.commit;

    return { repository: member.repository, branch: member.branch, commit: task.commit, integrated: true };
  }
}
