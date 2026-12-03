import { z } from 'zod';
import { isAlias, isMap, isScalar, parseDocument, visit } from 'yaml';
import { commit, repository, path, pin, name, descriptor, sourceVector, jsonObject } from './contracts.ts';

/** Trusted transport must enforce maxBytes while fetching, and return only regular Git blobs. */
export type DeploymentRead = (request: z.infer<typeof pin> & { maxBytes: number }) => Promise<unknown>;
const configSchema = z.strictObject({
  deployment: pin, runtime: pin, sources: sourceVector,
  supportedCapabilities: z.array(name).max(64),
});
const blobSchema = z.strictObject({ repository, commit, path, type: z.literal('file'), text: z.string() });
const catalogSchema = z.array(z.strictObject({ path })).max(32);
const hostSchema = descriptor.omit({ id: true, title: true, definition: true }).extend({ module: path.optional(), moduleSource: z.enum(['definition', 'runtime']).default('definition'), tool: name.optional() });
const portableSchema = z.strictObject({ files: z.array(path).max(32), inputs: z.array(name).max(64).optional() });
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
export async function loadDeployment(raw: unknown, read: DeploymentRead) {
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
    const blob = blobSchema.parse(await read({ ...request, maxBytes: deploymentBounds.fileBytes }));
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
    const host = hostSchema.parse(graph['x-host']);
    unique(host.capabilities, 'capability');
    if (host.capabilities.some(value => !config.supportedCapabilities.includes(value))) fail('Unsupported capability declaration');
    const portable = portableSchema.parse(graph['x-portable']);
    unique(portable.files, 'resource path');
    // References are exact repository-relative names, owned by this definition's directory.
    const owner = entry.path.slice(0, entry.path.lastIndexOf('/') + 1);
    if (!owner) fail('Definition requires a workflow-owned directory');
    for (const resource of portable.files) {
      if (!resource.startsWith(owner) || resource === entry.path || resource === config.deployment.path || /\.ya?ml$/.test(resource)) {
        fail('Escaping or unsupported resource reference');
      }
    }
    if (host.module && host.moduleSource === 'definition' && !portable.files.includes(host.module)) fail('Binding resource not declared');
    const definition = pin.parse({ ...config.deployment, path: entry.path });
    const { module: binding, moduleSource: _, tool: _tool, ...metadata } = host;
    const description = descriptor.parse({ ...metadata, id: workflow.id, title: workflow.name, definition });
    const resources = [];
    for (const resource of portable.files) {
      const blob = await load(resource);
      resources.push({ pin: pin.parse({ repository: blob.repository, commit: blob.commit, path: blob.path }), text: blob.text });
    }
    workflows.push({ descriptor: description, definitionText: file.text, resources, ...(binding ? { binding } : {}) });
  }
  return {
    provenance: { runtime: config.runtime, deployment: config.deployment, sources: config.sources },
    workflows,
    // Catalog + all definitions + declared opaque leaves, deduplicated in first-read order.
    closure: [...cache.values()].map(blob => ({ pin: pin.parse({ repository: blob.repository, commit: blob.commit, path: blob.path }), text: blob.text })),
  };
}
