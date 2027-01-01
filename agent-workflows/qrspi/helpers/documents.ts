import { execFileSync } from "node:child_process";
import { writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { assert } from "../../../packages/workflow-runtime/src/validation.ts";
import { type Pin } from "./workflow-binding.ts";
import { boundedText, limits } from "../../../packages/workflow-runtime/src/bounds.ts";
import { publicationCommand, publicationScope, publicationBackoff, publicationDiagnostic, PublicationCommandError, privateCommandDiagnostic, type PublicationOptions } from "../../../packages/workflow-runtime/src/publication-command.ts";

export class Documents {
  root: string;
  workspace: string;
  readonly options: PublicationOptions;
  constructor(root: string, workspace: string, options: PublicationOptions = {}) {
    this.root = root;
    this.workspace = workspace;
    this.options = options;
  }
  call(args: string[], input?: string): any {
    this.options.signal?.throwIfAborted();
    const deadline = Math.min(Date.now()+180000,this.options.deadline??Infinity,Number(process.env.PUBLICATION_DEADLINE_MS??Infinity),Number(process.env.WORKFLOW_EXECUTION_DEADLINE??Infinity));

    assert(deadline>Date.now(),"Publication deadline exceeded");

    return JSON.parse(
      execFileSync(
        "nugs",
        [...args, "--remote", process.env.NUGS_STORAGE_URL!],
        {
          cwd: this.root,
          input,
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          timeout: Math.max(1,deadline-Date.now()),
          killSignal: "SIGKILL",
          stdio: ["pipe", "pipe", "pipe"],
        },
      ),
    );
  }
  async callAsync(args: string[], input?: string): Promise<any> {
    return publicationScope(this.options,async(signal,deadline)=>publicationCommand("nugs",[...args,"--remote",process.env.NUGS_STORAGE_URL!],this.root,signal,deadline,input));
  }
  async readyAsync(seed: any) {
    assert(seed.workspace===this.workspace && seed.workspace_ref && seed.engagement,"Workspace handoff mismatch");

    return this.callAsync(["documents","list","--workspace",this.workspace,"--limit","1"]);
  }
  async readAsync(resource: string, snapshot?: string) {
    const r=(await this.callAsync(["documents","read","--workspace",this.workspace,"--name",resource,...(snapshot?["--snapshot",snapshot]:[])])).document;

    assert(r?.text!==undefined && r.version,"Document read failed");

    return r;
  }
  ready(seed: any) {
    // The published explicit CI transport works in an UNATTACHED directory.
    // Do not invent a new machine-local workspace_ref or restore Beads merely
    // to read authored documents. The trusted native handoff supplies identity.
    assert(
      seed.workspace === this.workspace &&
        seed.workspace_ref &&
        seed.engagement,
      "Workspace handoff mismatch",
    );

    return this.call([
      "documents",
      "list",
      "--workspace",
      this.workspace,
      "--limit",
      "1",
    ]);
  }
  read(resource: string, snapshot?: string) {
    const r = this.call([
      "documents",
      "read",
      "--workspace",
      this.workspace,
      "--name",
      resource,
      ...(snapshot ? ["--snapshot", snapshot] : []),
    ]).document;

    assert(r?.text !== undefined && r.version, "Document read failed");

    return r;
  }
  async pin(pin: Pin, current = false) {
    const doc = await this.readAsync(pin.resource, current ? undefined : pin.snapshot);

    assert(
      doc.version === pin.version,
      "Document pin mismatch: " + pin.resource,
    );

    return doc.text as string;
  }
  async save(resource: string, text: string, previous?: Pick<Pin, "resource" | "version">): Promise<Pin> {
    boundedText(text, limits.document, "publication document");
    assert(!previous || previous.resource === resource, "Publication expected pin resource mismatch");

    return publicationScope(this.options, async (signal, deadline) => {
      const call = (args: string[], input?: string) => publicationCommand("nugs", [...args, "--remote", process.env.NUGS_STORAGE_URL!], this.root, signal, deadline, input);

      const read = async (snapshot?: string) => {
        try {
          const doc = (await call(["documents", "read", "--workspace", this.workspace, "--name", resource, ...(snapshot ? ["--snapshot", snapshot] : [])])).document;

          assert(typeof doc?.text === "string" && doc.version && doc.commit, "Document read failed");

          return doc;
        } catch (error) { if (error instanceof PublicationCommandError && error.operationCode === "not_found" && !snapshot) return undefined;

          throw error; }
      };

      const pin = (doc: any): Pin => ({ resource, version_kind: "git-blob", version: doc.version, snapshot: doc.commit });

      for (let attempt = 1; attempt <= 3; attempt++) {
        signal.throwIfAborted();

        try {
          const receipt = (await call(["documents", "upsert", "--workspace", this.workspace, "--name", resource, "--file", "-",
            ...(previous ? ["--expected", previous.version] : [])], text)).receipt;

          assert(receipt?.version && receipt.commit, "Missing native publication receipt");
          const doc = await read(receipt.commit);

          assert(doc.version === receipt.version && doc.text === text, "Native publication readback mismatch");

          return pin(doc);
        } catch (error) {
          try { await publicationDiagnostic(this.options, { resource, attempt, failure: privateCommandDiagnostic(error) }, signal); }
          catch { signal.throwIfAborted();

            throw error; } // No further effects after evidence failure.

          signal.throwIfAborted();
          // Even unknown failures can be lost acknowledgements. Read first;
          // unavailable observation never authorizes another mutation.
          const observed = await read();

          if (observed?.text === text) return pin(observed);

          assert((observed?.version ?? "") === (previous?.version ?? ""), "Publication conflict; retained remote content differs");

          if (!(error instanceof PublicationCommandError && error.transient) || attempt === 3) throw error;

          await publicationBackoff(attempt, signal);
        }
      }

      throw new Error("Publication retry budget exhausted");
    });
  }
}

export async function protocol(root: string) {
  const load = (name: string) =>
    import(pathToFileURL(join(root, "src", name)).href);

  return {
    ...(await load("review-protocol.ts")),
    ...(await load("protocol.ts")),
  };
}

export async function publish(root: string, docs: Documents, request: any, previous?: Pin) {
  const file = join(docs.root, "request-to-publish.json");

  writeFileSync(file, JSON.stringify(request));
  const transport = fileURLToPath(
    new URL("./nugs-transport.ts", import.meta.url),
  );

  chmodSync(transport, 0o700);
  const result = await publicationScope(docs.options, async (signal, deadline) => {
    try { return await publicationCommand(
      process.execPath,
      [
        "--experimental-strip-types",
        join(root, "cli/review.ts"),
        "publish",
        "--workspace",
        docs.workspace,
        "--root",
        docs.root,
        "--file",
        file,
        "--repository",
        process.env.REVIEW_REPOSITORY!,
        "--app-url",
        process.env.REVIEW_APP_URL!,
        ...(previous ? ["--expected", previous.version] : []),
      ],
      docs.root, signal, deadline, undefined, { NUGS_BIN: transport, PUBLICATION_OWNED_GROUP: "true" },
      async stderr => { await publicationDiagnostic(docs.options, { operation: "review-transport", stderr }, signal); });
    } catch (error) {
      try { await publicationDiagnostic(docs.options, { operation: "review-publish", failure: privateCommandDiagnostic(error) }, signal); }
      catch { signal.throwIfAborted(); }

      throw error;
    }
  });

  assert(result.receipt?.version && result.link, "Review CLI did not publish");
  const pin: Pin = {
    resource: result.receipt.name,
    version_kind: "git-blob",
    version: result.receipt.version,
    snapshot: result.receipt.commit,
  };

  return { pin, link: result.link };
}
