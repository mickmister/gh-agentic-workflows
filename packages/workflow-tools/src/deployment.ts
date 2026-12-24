import { z } from 'zod';
import { isAlias, isMap, isScalar, parseDocument, visit } from 'yaml';
import { commit, repository, path, pin, name, descriptor, sourceVector, jsonObject } from './contracts.ts';

/** Trusted transport enforces fetch bounds; listings are complete immutable Git trees, not worktree scans. */
export type DeploymentRead = (request: z.infer<typeof pin> & { maxBytes: number }) => Promise<unknown>;
export type DeploymentList = (request: z.infer<typeof pin> & { maxEntries: number }) => Promise<unknown>;
export type DeploymentTransport = { read: DeploymentRead; list: DeploymentList };
const configSchema = z.strictObject({
  deployment: pin, runtime: pin, sources: sourceVector,
  supportedCapabilities: z.array(name).max(64),
});
const blobSchema = z.strictObject({ repository, commit, path, type: z.literal('file'), text: z.string() });
const catalogSchema = z.array(z.strictObject({ path })).max(32);
const listingSchema = z.strictObject({ repository, commit, path,
  entries: z.array(z.strictObject({ path, type: z.literal('blob'), mode: z.enum(['100644', '100755']) })).max(256),
});

export const deploymentBounds = Object.freeze({ fileBytes: 128000, totalBytes: 2048000, files: 256, yamlDepth: 64 });

function fail(message: string): never { throw new Error(`Deployment: ${message}`); }

function unique(values: string[], label: string) {
  if (new Set(values).size !== values.length) fail(`Duplicate ${label}`);
}

/** No aliases, anchors, tags, merge keys, multiple documents or parser warnings. */
function yaml(text: string): unknown {
  const doc = parseDocument(text, { version: '1.2', uniqueKeys: true, merge: false, strict: true });

  if (doc.errors.length || doc.warnings.length || doc.directives.yaml.version !== '1.2') fail('Invalid or unsupported YAML');

  visit(doc, (_key, node, ancestors) => {
    if (ancestors.length > deploymentBounds.yamlDepth) fail('YAML nesting exceeds bound');

    if (!node || typeof node !== 'object') return;

    if (isAlias(node) || ('anchor' in node && node.anchor) || ('tag' in node && node.tag)) fail('YAML aliases, anchors and tags are unsupported');

    // Check the AST before toJS(): non-string keys can collapse onto string keys.
    if (isMap(node)) {
      const keys = new Set<string>();

      for (const pair of node.items) {
        if (!isScalar(pair.key) || typeof pair.key.value !== 'string') fail('YAML mapping keys must be strings');

        if (pair.key.value === '<<') fail('YAML merge keys are unsupported');

        if (keys.has(pair.key.value)) fail('Duplicate YAML mapping key');

        keys.add(pair.key.value);
      }
    }
  });

  return doc.toJS({ maxAliasCount: 0 });
}

/** Read-only candidate loader; not an executor, scheduler, admission service or authoring API. */
export async function loadDeployment(raw: unknown, transport: DeploymentTransport) {
  // Copy and validate authority before the first read. Runtime has no source-derived default.
  const config = configSchema.parse(raw);

  unique(config.supportedCapabilities, 'supported capability');
  const cache = new Map<string, z.infer<typeof blobSchema>>();
  let total = 0;

  async function load(file: string) {
    path.parse(file);
    const prior = cache.get(file);

    if (prior) return prior;

    if ([...cache.keys()].some(other => other.startsWith(file + '/') || file.startsWith(other + '/'))) fail('Ambiguous file/directory resource paths');

    if (cache.size >= deploymentBounds.files) fail('Resource count exceeds bound');

    const request = pin.parse({ ...config.deployment, path: file });
    const blob = blobSchema.parse(await transport.read({ ...request, maxBytes: deploymentBounds.fileBytes }));

    if (blob.repository !== request.repository || blob.commit !== request.commit || blob.path !== request.path) fail('Pinned read identity mismatch');

    const bytes = new TextEncoder().encode(blob.text).byteLength;

    if (bytes > deploymentBounds.fileBytes || total + bytes > deploymentBounds.totalBytes) fail('Resource size exceeds bound');

    if (blob.text.includes('\0')) fail('Binary resources are unsupported');

    total += bytes;
    cache.set(file, blob);

    return blob;
  }

  const catalogFile = await load(config.deployment.path);

  // JSON syntax plus YAML's duplicate-key detection: JSON.parse alone silently overwrites keys.
  yaml(catalogFile.text);
  const catalog = catalogSchema.parse(JSON.parse(catalogFile.text));

  unique(catalog.map(entry => entry.path), 'definition path');
  // Validate the COMPLETE union before fetching any definition/resource body.
  const inventory = new Set<string>([config.deployment.path]);
  const packages = new Map<string, string[]>();

  for (const entry of catalog) {
    if (!/\.ya?ml$/.test(entry.path)) fail('Definition must be YAML');

    const separator = entry.path.lastIndexOf('/');

    if (separator < 1) fail('Definition requires a workflow-owned directory');

    const root = entry.path.slice(0, separator);

    if (packages.has(root)) continue;

    const request = pin.parse({ ...config.deployment, path: root });
    const listing = listingSchema.parse(await transport.list({ ...request, maxEntries: deploymentBounds.files }));

    if (listing.repository !== request.repository || listing.commit !== request.commit || listing.path !== root) fail('Pinned listing identity mismatch');

    const files = listing.entries.map(item => item.path);

    unique(files, 'listing path');

    for (const file of files) {
      if (!file.startsWith(root + '/')) fail('Escaping package resource');

      if (file.split('/').length > deploymentBounds.yamlDepth) fail('Resource depth exceeds bound');

      inventory.add(file);
    }

    packages.set(root, files);
  }

  const paths = [...inventory];

  if (paths.length > deploymentBounds.files) fail('Resource count exceeds bound');

  for (const file of paths) {
    if (paths.some(other => other.startsWith(file + '/'))) fail('Ambiguous file/directory resource paths');
  }

  for (const entry of catalog) {
    const root = entry.path.slice(0, entry.path.lastIndexOf('/'));

    if (!packages.get(root)?.includes(entry.path)) fail('Missing definition in package tree');

    if (entry.path === config.deployment.path) fail('Catalog cannot be a definition');
  }

  const ids = new Set<string>();
  const workflows = [];

  for (const entry of catalog) {
    if (!/\.ya?ml$/.test(entry.path)) fail('Definition must be YAML');

    if (entry.path === config.deployment.path) fail('Catalog cannot be a definition');

    const file = await load(entry.path);
    const graph = jsonObject.parse(yaml(file.text));

    if (graph.schema_version !== '1.0') fail('Unsupported Spec Kit schema');

    const workflow = z.object({ id: name, name: z.string().min(1), version: z.string().min(1) }).parse(graph.workflow);

    if (ids.has(workflow.id)) fail('Duplicate workflow identity');

    ids.add(workflow.id);
    const definition = pin.parse({ ...config.deployment, path: entry.path });
    // These fields retain native interface declarations, not an invented JSON Schema or host policy.
    const description = descriptor.parse({ id: workflow.id, title: workflow.name, definition, interfaceEncoding: 'spec-kit-native',
      inputSchema: jsonObject.parse(graph.inputs ?? {}), outputSchema: jsonObject.parse(graph.outputs ?? {}),
      capabilities: [], effects: 'workflow-owned', qualification: [],
    });
    const resources = [];
    const root = entry.path.slice(0, entry.path.lastIndexOf('/'));

    for (const resource of packages.get(root)!) {
      if (resource === entry.path) continue;

      const blob = await load(resource);

      resources.push({ pin: pin.parse({ repository: blob.repository, commit: blob.commit, path: blob.path }), text: blob.text });
    }

    workflows.push({ descriptor: description, definitionText: file.text, resources });
  }

  return {
    provenance: { runtime: config.runtime, deployment: config.deployment, sources: config.sources },
    workflows,
    // Catalog + complete package trees, deduplicated in first-read order.
    closure: [...cache.values()].map(blob => ({ pin: pin.parse({ repository: blob.repository, commit: blob.commit, path: blob.path }), text: blob.text })),
  };
}
