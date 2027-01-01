import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export interface SourceLocation { file: string; line: number; column: number }
export interface SourceOperation extends SourceLocation {
  kind: string; id?: string; scope: string[];
}
export interface SourceManifest {
  id?: string; version?: string; location: SourceLocation;
  files: Record<string, string>; operations: SourceOperation[]; warnings: string[];
}

/** Syntax only: never imports/evaluates the workflow or its helpers. */
export function sourceManifests(entry = fileURLToPath(new URL('./workflows.ts', import.meta.url))): SourceManifest[] {
  const root = dirname(resolve(entry));
  const sources = new Map<string, ts.SourceFile>();
  const hashes: Record<string, string> = {};

  const load = (file: string) => {
    const cached = sources.get(file);

    if (cached) return cached;

    const text = readFileSync(file, 'utf8');
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

    sources.set(file, source);
    hashes[relative(root, file)] = createHash('sha256').update(text).digest('hex');

    return source;
  };

  const location = (node: ts.Node): SourceLocation => {
    const source = node.getSourceFile();
    const pos = source.getLineAndCharacterOfPosition(node.getStart());

    return { file: relative(root, source.fileName), line: pos.line + 1, column: pos.character + 1 };
  };

  const literal = (node?: ts.Node) => node && ts.isStringLiteralLike(node) ? node.text : undefined;

  const property = (node: ts.Node | undefined, key: string) => {
    if (!node || !ts.isObjectLiteralExpression(node)) return undefined;

    const prop = node.properties.find(p => p.name && (ts.isIdentifier(p.name) || ts.isStringLiteralLike(p.name)) && p.name.text === key);

    return prop && ts.isPropertyAssignment(prop) ? prop.initializer : undefined;
  };

  const resolveName = (source: ts.SourceFile, name: string, seen = new Set<string>()): ts.Node | undefined => {
    const key = `${source.fileName}:${name}`;

    if (seen.has(key)) return undefined;

    seen.add(key);

    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;

      if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return declaration.initializer;
        }
      }

      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;

      const bindings = statement.importClause?.namedBindings;

      if (!bindings || !ts.isNamedImports(bindings)) continue;

      const imported = bindings.elements.find(e => e.name.text === name);
      const specifier = statement.moduleSpecifier.text;

      if (!imported || !specifier.startsWith('.')) continue;

      const file = resolve(dirname(source.fileName), specifier.replace(/\.js$/, '.ts'));
      const rel = relative(root, file);

      if (rel.startsWith('..')) return undefined;

      try { return resolveName(load(file), imported.propertyName?.text ?? imported.name.text, seen); } catch { return undefined; }
    }

    return undefined;
  };

  const isFunction = (node: ts.Node): node is ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression =>
    ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node);
  const manifests: SourceManifest[] = [];
  const source = load(resolve(entry));
  const factories = new Set<string>();

  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || literal(statement.moduleSpecifier) !== '@tanstack/workflow-core') continue;

    const bindings = statement.importClause?.namedBindings;

    if (bindings && ts.isNamedImports(bindings)) {
      for (const binding of bindings.elements) {
        if ((binding.propertyName?.text ?? binding.name.text) === 'createWorkflow') factories.add(binding.name.text);
      }
    }
  }

  const find = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'handler') {
      const factory = node.expression.expression;

      if (ts.isCallExpression(factory) && ts.isIdentifier(factory.expression) && factories.has(factory.expression.text)) {
        const manifest: SourceManifest = { id: literal(property(factory.arguments[0], 'id')), version: literal(property(factory.arguments[0], 'version')),
          location: location(node), files: {}, operations: [], warnings: [] };
        const active = new Set<ts.Node>();

        const scanFunction = (fn: ts.Node | undefined, index: number, scope: string[]) => {
          if (!fn || !isFunction(fn) || !fn.body || !fn.parameters[index] || !ts.isIdentifier(fn.parameters[index].name)) {
            manifest.warnings.push('Unsupported handler/helper signature');

            return;
          }

          if (active.has(fn)) {
            manifest.warnings.push('Recursive helper: remaining operations unknown');

            return;
          }

          active.add(fn);
          const ctx = (fn.parameters[index].name as ts.Identifier).text;

          const walk = (child: ts.Node, flags: string[]) => {
            // Callback bodies and nested functions are not workflow-level operations.
            if (isFunction(child)) return;

            const nested = [...flags];

            if (ts.isIterationStatement(child, false)) nested.push('loop: repeated/unknown count');

            if (ts.isIfStatement(child) || ts.isSwitchStatement(child) || ts.isConditionalExpression(child) ||
                (ts.isBinaryExpression(child) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(child.operatorToken.kind))) nested.push('conditional: possible only');

            if (ts.isTryStatement(child)) nested.push('try/catch: possible only');

            if (ts.isVariableDeclaration(child) && child.initializer && ts.isIdentifier(child.initializer) && child.initializer.text === ctx) {
              manifest.warnings.push(`Context alias/destructuring not followed at ${location(child).line}`);
            }

            if (ts.isCallExpression(child)) {
              const callee = child.expression;

              if (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === ctx) {
                const kind = callee.name.text;

                if (['step', 'waitForEvent', 'approve', 'sleep', 'sleepUntil'].includes(kind)) {
                  const options = kind === 'approve' ? child.arguments[0] : child.arguments[1];
                  const id = kind === 'step' ? literal(child.arguments[0]) : literal(property(options, 'id'));

                  manifest.operations.push({ ...location(child), kind, id, scope: [...nested, ...(!id ? ['dynamic/implicit ID: not statically matchable'] : [])] });
                } else manifest.warnings.push(`Unsupported ctx.${kind} at ${location(child).line}`);
              } else {
                if (ts.isElementAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === ctx) {
                  manifest.warnings.push(`Computed context method not followed at ${location(child).line}`);
                }

                const index = child.arguments.findIndex(arg => ts.isIdentifier(arg) && arg.text === ctx);

                if (index >= 0) {
                  const helper = ts.isIdentifier(callee) ? resolveName(child.getSourceFile(), callee.text) : undefined;

                  scanFunction(helper, index, [...nested, 'helper']);
                }
              }
            }

            ts.forEachChild(child, next => walk(next, nested));
          };

          walk(fn.body, scope);
          active.delete(fn);
        };

        const handler = node.arguments[0];

        scanFunction(handler && ts.isIdentifier(handler) ? resolveName(source, handler.text) : handler, 0, []);

        if (!manifest.id || !manifest.version) manifest.warnings.push('Dynamic workflow ID/version');

        manifest.files = { ...hashes };
        manifests.push(manifest);

        return;
      }
    }

    ts.forEachChild(node, find);
  };

  find(source);

  return manifests;
}
