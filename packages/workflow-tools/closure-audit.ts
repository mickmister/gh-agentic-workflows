import ts from 'typescript';
import { createHash } from 'node:crypto';

export const extensionAudit = {
  package: 'devframe', version: '1.4.0', module: 'services-install-DCuDzMJ-.mjs',
  sha256: '6a178cc92321f9bc4b7d105ab96d35acff77539079466a9085b15c0c1415a5f7',
  feature: 'descriptor-only service installation', policy: 'ctx.services.install non-configurably denied before fixed canonical registration',
};
export const assetLoaderAudit = { package: 'devframe', version: '1.4.0', module: 'remote-assets-Dlu5QP6E.mjs',
  sha256: '5a26ef994b0ae493d080fcaca4d1ff100d2702565ee629d6c76b7f86323dd597',
  feature: 'resolveInstalled remote assets via hostStatic', policy: 'ctx.views.hostStatic non-configurably denied before canonical registration' };
export const runtimeLoaderAudit = { module: 'rolldown-runtime-BVN1G_yT.mjs', sha256: 'b9fe8a42f9f029a922e1a1e655e905b4301babf04bfb28b1ea848bb9cc5973b2',
  policy: 'only named n (__exportAll) import supported; r (__require) and namespace/reexports forbidden' };
export const h3LoaderAudit = { module: 'h3/dist/h3.mjs', sha256: '51883780afd838c342d33bf1e1cc505346e044b854ca3cdb09d1b26c4be004bf',
  policy: 'legacy toNodeHandler loader must be eliminated from output; literal srvx/node is never runtime external authority' };
export const wsLoaderAudit = { module: 'crossws/dist/_chunks/libs/ws.mjs', sha256: 'bc78f9ad9e4f1576249e4e6c8cfb38a092f411215a83786c516baeb71a928eee',
  policy: 'unused WebSocket adapter, optional native package loaders must not survive output' };

export function auditDynamicImports(path: string, text: string) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  let count = 0;
  const reviewedAssets = path.endsWith('/' + assetLoaderAudit.module)
    && createHash('sha256').update(text).digest('hex') === assetLoaderAudit.sha256;
  const reviewedRuntime = path.endsWith('/' + runtimeLoaderAudit.module) && createHash('sha256').update(text).digest('hex') === runtimeLoaderAudit.sha256;
  const reviewedH3 = path.endsWith('/' + h3LoaderAudit.module) && createHash('sha256').update(text).digest('hex') === h3LoaderAudit.sha256;
  const reviewedWs = path.endsWith('/' + wsLoaderAudit.module) && createHash('sha256').update(text).digest('hex') === wsLoaderAudit.sha256;
  const reviewed = reviewedWs || reviewedH3 || reviewedRuntime || reviewedAssets || path.endsWith('/' + extensionAudit.module) && createHash('sha256').update(text).digest('hex') === extensionAudit.sha256;

  function visit(node: ts.Node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text.endsWith('/' + runtimeLoaderAudit.module)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;

      if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings) || clause.name
        || clause.namedBindings.elements.some(item => (item.propertyName ?? item.name).text !== 'n')) throw Error(`Unsupported bundled loader alias: ${path}`);
    }

    // Narrow supported source contract: acquiring module loader APIs at all is
    // forbidden outside this exact disabled upstream extension. This rejects
    // namespace/computed access, aliases, destructuring and reexports before a
    // loader value can escape into arbitrary dataflow. Ordinary static imports
    // from node:module are restricted to builtinModules (bundle tooling only).
    if (!reviewed && (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      && ['module', 'node:module'].includes(node.moduleSpecifier.text)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;

      if (!clause?.namedBindings || !ts.isNamedImports(clause.namedBindings)
        || clause.name || clause.namedBindings.elements.some(item => (item.propertyName ?? item.name).text !== 'builtinModules'))
        throw Error(`Unsupported module loader acquisition: ${path}`);
    }

    const literalBuiltin = ts.isIdentifier(node) && node.text === 'getBuiltinModule'
      && ts.isPropertyAccessExpression(node.parent) && ts.isCallExpression(node.parent.parent)
      && node.parent.parent.expression === node.parent && node.parent.parent.arguments.length === 1
      && ts.isStringLiteral(node.parent.parent.arguments[0])
      && ['crypto', 'node:crypto', 'node:fs'].includes(node.parent.parent.arguments[0].text);

    if (!reviewed && !literalBuiltin && ts.isIdentifier(node) && ['require', 'createRequire', '__require', 'getBuiltinModule'].includes(node.text))
      throw Error(`Unsupported loader construct: ${path}`);

    if (!reviewed && ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;

      if (ts.isIdentifier(node.expression) && ['module', 'process'].includes(node.expression.text)
        || ts.isStringLiteralLike(key) && ['require', 'createRequire', 'getBuiltinModule', 'constructor'].includes(key.text))
        throw Error(`Unsupported computed loader access: ${path}`);
    }

    if (!reviewed && ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]) && ['module', 'node:module'].includes(node.arguments[0].text))
      throw Error(`Unsupported module loader acquisition: ${path}`);

    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && (!node.arguments[0] || !ts.isStringLiteralLike(node.arguments[0]))) {
      if (!reviewed)
        throw Error(`Unreviewed dynamic import: ${path}`);

      count++;
    }

    ts.forEachChild(node, visit);
  }

  visit(file);

  if (count > 1) throw Error('Unexpected extension import count');

  return count;
}
