# Shared worker tools and skills

The Pi invocation host (`src/agent-invocation.ts`) uses the same operation catalog
for authenticated host validation, discovery and extension registration. Local
`development-native.ts` and remote `remote-native.ts` compose `workerDispatcher`
with their actual mechanics and immutable role policy. Local development only
implements list/read/write; remote Git development additionally implements the Git
and check-evidence operations. Reviewer write/commit/submit grants are rejected
before inference. Native-read readers receive discovery, result submission and a
skill-only `read`, never source tools. Skills do not grant permissions.

`worker_discover {}` and compatibility `workspace_operation {area:"help"}` return
the effective declarations and skill origins/content identities. Focused tools
are `source_list`, `source_read`, `source_write`, `source_git_status`,
`source_git_commit`, `source_git_submit`, `source_git_history`, `source_git_log`,
`source_git_show`, `source_git_diff`, `source_check_read`, as policy/mechanics
permit. `workspace_operation {area:"source",operation:"git-log",args:{member:...}}`
is an adapter to the very same validator and dispatcher, not another authority.
No delegation tools or worker-count shape exist. Descriptions contain exact
mechanical recipes. Submission/result schemas reuse the sourceSubmission and
AgentResult contracts; bundle review still uses the workflow-owned result schema.
Sealed results deny all task tools (including read/discovery); identical result
submission can reconcile its durable receipt. Session reuse remains within a run.

## Implemented deployment configuration

Admit `agent-workflows/skills.json` alongside deployment prompts/policies in the
existing immutable resource closure (`resources` in remote-catalog.json or the
local workflow profile). A missing configuration means repository discovery on,
no deployment additions. Configured resources are read from exact admitted blobs,
not arbitrary runtime checkout files. Example supported syntax:

```json
{
  "version": 1,
  "repositoryDiscovery": true,
  "global": {"include": ["skills/common/SKILL.md"]},
  "sets": {"delivery": ["skills/git/SKILL.md"]},
  "roles": {
    "implementer": {"sets": ["delivery"]},
    "reviewer": {
      "sets": ["delivery"],
      "include": ["skills/review/SKILL.md"],
      "exclude": ["unwanted-repo-skill"],
      "override": {"common": "skills/review-common/SKILL.md"}
    }
  }
}
```

Those illustrative skill files must actually exist with valid native Pi
frontmatter; explicitly admit each selected SKILL.md and every supporting file it
may read. `include`, `sets`, `exclude`, `override` are accepted on both global and
role selections. Role overrides supersede global overrides. Exclusions win over
inclusions/overrides. Override keys are declared native skill names; mismatched
keys fail. Shared sets reference definitions without copying them. Unknown sets
fail. Repeated identical packages collapse; conflicting same-name content fails
unless deliberately excluded or overridden. Global means within this deployment,
not the machine user's Pi/Agent Skills directories. The checked-in
`agent-workflows/skills.json` and remote catalog are a working shared-set example.

By default every assigned source checkout root is searched recursively beneath
its own `.agents/skills` and `.pi/skills`, with no author enumeration. Discovery
uses pinned Pi discovery: directory-style SKILL.md packages (including nested
packages) and frontmatter-bearing Markdown files directly in each discovery root.
It retains supporting files under each selected file's directory, preserving safe
relative references. Native Pi ignore rules and metadata validation apply.
No ancestor, machine HOME or sibling-worktree discovery occurs. Symlink/special
entries are rejected rather than following them. Native-read gets zero source
roots even when deployment skills are configured. Trusted callers of
`runWorkflowHost` can supply `sourceRoots`; invocation/workflow payloads cannot.
Explicit deployment selections require directory-style `SKILL.md`, not npm/Git
skill packages. Default repository discovery also supports root Markdown skills.

Selected files are copied into `native/<origin>/skills/<invocation>/`, with
`manifest.json` recording origins, SHA-256 identities and excluded/duplicate
choices. `worker-tools.json` records the native registration surface. Existing
private invocation evidence retention collects these files. Preflight validates
policy and resolves skills before the native attempted mark; run snapshots the
current assigned source skills again before launching inference. Repository skill
content can therefore change between turns, with each turn independently retained.
Skill scripts are retained resources, not executable grants: workers have no shell.

The Spec Kit native-policy path uses the same configuration and resolver at
`workflow-pi.ts` launch, with the actual graph-assigned role (including fanout).
Legacy settings.skills selections remain effective alongside deployment selections.
`prepare` automatically admits repository skill trees and supporting files from the
reviewed Git revision; dirty checkout content and machine HOME are never discovery
inputs. Explicit deployment config/packages still belong in the graph's admitted
files. `.pi/skills` resources are supported; executable `.pi` settings/resources
remain forbidden. Skill/config inputs cannot be native edit targets.
Each native session retains `skills/manifest.json`; `native-resources.json` includes
the effective origins and content identities. Native read retains its operator
ceiling and snapshot scope, additionally allowing only exact effective retained
skill files, not other session files or original checkout paths. Resolved skills
are not limited by the legacy explicit settings.skills array's validation limit.

Pi 1.5.2's actual `loadSkills` parses the retained skill entries; the launcher retains
`--no-skills` to disable ambient resources but supplies each effective file with
native `--skill`. Pi advertises metadata and progressively loads bodies. The
host's restricted `read {path,base?,offset?,length?}` supports absolute advertised
locations and relative supporting-file references resolved against a skill
directory, rejects files outside the effective retained set, and returns complete
character windows. It is not a general filesystem read. Source reads use
`source_read`; this distinction keeps no-source readers isolated.

The deterministic test `test/worker-foundation.test.ts` runs the pinned native
resource loader and actual production extension over the authenticated host
socket without inference. Existing loopback-provider tests exercise the actual
Pi launcher, native output and resumed sessions. This slice is not a TanStack
implementation or a first full development-delivery proof.
