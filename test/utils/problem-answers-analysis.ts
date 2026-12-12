import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as ts from 'typescript';

/**
 * WHICH ROUTES CAN ANSWER 404 AND 409 (K1), read off the source.
 *
 * A route answers 404 when something on its way throws a NotFoundException (or sends HttpStatus.NOT_FOUND), and 409 when something on its way throws a ConflictException
 * (or sends HttpStatus.CONFLICT): the lesson, the year or the version is gone, the request clashes with how the schedule stands now. The way is the controller's handler and
 * what it calls, followed through the services it holds (`this.service.method()`), the methods of its own class (`this.method()`) and the plain functions it imports
 * (`helper()`), to any depth. Nothing is run: the source files are parsed and no more, which is why the answer is "can", never "does".
 *
 * Followed by name and by import, not by type: a function is the one of that name that the file defines or imports, a service the class of the type its constructor names.
 * A call that goes through a variable or an interface is not followed, so a refusal that is only thrown there is not found; that is a limit of this reading, and the document
 * says "can answer" for what it finds, not "cannot" for what it does not.
 *
 * The result is committed as src/openapi/problem-answers.ts and held to this reading by test/openapi-answers.openapi-spec.ts, which writes it under OPENAPI_WRITE=1
 * (`npm run openapi:generate`) and otherwise fails when the committed list is not what the source says.
 */

type FunctionLike = ts.Node & { body?: ts.Node };

interface ClassInfo {
  methods: Map<string, FunctionLike>;
  props: Map<string, string>;
  /** The class it extends, if any: a method it does not define itself may be its base's, which is not followed. */
  base: string | null;
}

type Edge =
  | { kind: 'function'; name: string; file: string }
  | { kind: 'self'; cls: string; name: string }
  | { kind: 'service'; cls: string; prop: string; name: string }
  /** A call this reading does not follow (a namespace or default import, a static method), named so that it can be told. */
  | { kind: 'unfollowed'; form: string; where: string };

interface Facts {
  notFound: boolean;
  conflict: boolean;
  edges: Edge[];
}

export interface ProblemAnswers {
  /** The operationIds (`Controller_method`) of the handlers that can answer 404. */
  notFound: string[];
  /** The operationIds of the handlers that can answer 409. */
  conflict: string[];
  /** Every handler the reading saw, so that a route whose handler it could not see (a composed decorator) is told, not missed. */
  handlers: string[];
  /** The calls on the way from a handler that the reading does not follow, by handler: `form  where`. A form met here is a gap in the list, not a promise. */
  unfollowed: Array<{ handler: string; form: string }>;
}

const HTTP_DECORATOR = /^(Get|Post|Put|Patch|Delete)\b/;

/** The class that holds the database connection: what it throws is the pool's, answered by the filter, and no route is made 404 or 409 by going through it. */
const NOT_FOLLOWED = new Set(['PrismaService']);

function sourceFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.ts$/.test(entry.name) && !/\.(?:spec|e2e-spec|openapi-spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

const resolveModule = (from: string, specifier: string): string | null => {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(dirname(from), specifier);
  return [`${base}.ts`, join(base, 'index.ts')].find((candidate) => existsSync(candidate)) ?? null;
};

export function analyseProblemAnswers(srcRoot: string, operationIdOf: (controller: string, method: string) => string): ProblemAnswers {
  const classes = new Map<string, ClassInfo>();
  const functions = new Map<string, Map<string, FunctionLike[]>>();
  const imports = new Map<string, Map<string, { from: string; name: string }>>();
  const reexports = new Map<string, string[]>();
  /** The names a file imports as `* as name` or as the default of a module of the gateway: what a call through them goes to is not followed. */
  const unfollowedImports = new Map<string, Map<string, string>>();
  const controllers: string[] = [];

  for (const file of sourceFiles(srcRoot)) {
    const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const own = new Map<string, FunctionLike[]>();
    const imported = new Map<string, { from: string; name: string }>();
    const reexported: string[] = [];
    const opaque = new Map<string, string>();
    functions.set(file, own);
    imports.set(file, imported);
    reexports.set(file, reexported);
    unfollowedImports.set(file, opaque);
    const addFunction = (name: string, node: FunctionLike): void => void own.set(name, [...(own.get(name) ?? []), node]);

    source.forEachChild((node) => {
      if (ts.isImportDeclaration(node) && node.importClause && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = resolveModule(file, node.moduleSpecifier.text);
        const bindings = node.importClause.namedBindings;
        if (from && bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) imported.set(element.name.text, { from, name: (element.propertyName ?? element.name).text });
        }
        if (from && bindings && ts.isNamespaceImport(bindings)) opaque.set(bindings.name.text, 'namespace import');
        if (from && node.importClause.name) opaque.set(node.importClause.name.text, 'default import');
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const from = resolveModule(file, node.moduleSpecifier.text);
        if (from) reexported.push(from);
      } else if (ts.isClassDeclaration(node) && node.name) {
        const extended = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression.getText() ?? null;
        const info: ClassInfo = { methods: new Map(), props: new Map(), base: extended };
        for (const member of node.members) {
          if (ts.isMethodDeclaration(member)) info.methods.set(member.name.getText(), member);
          else if (ts.isConstructorDeclaration(member)) {
            for (const parameter of member.parameters) {
              if (parameter.type && ts.isIdentifier(parameter.name)) info.props.set(parameter.name.text, parameter.type.getText().replace(/<.*$/, ''));
            }
          } else if (ts.isPropertyDeclaration(member) && member.type) info.props.set(member.name.getText(), member.type.getText().replace(/<.*$/, ''));
        }
        classes.set(node.name.text, info);
        if ((ts.getDecorators(node) ?? []).some((decorator) => /^Controller\b/.test(decorator.expression.getText()))) controllers.push(node.name.text);
      } else if (ts.isFunctionDeclaration(node) && node.name) addFunction(node.name.text, node);
      else if (ts.isVariableStatement(node)) {
        for (const declaration of node.declarationList.declarations) {
          const value = declaration.initializer;
          if (ts.isIdentifier(declaration.name) && value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) addFunction(declaration.name.text, value);
        }
      }
    });
  }

  const findFunction = (file: string, name: string, depth = 0): FunctionLike[] => {
    if (depth > 4) return [];
    const found = functions.get(file)?.get(name);
    if (found) return found;
    for (const from of reexports.get(file) ?? []) {
      const through = findFunction(from, name, depth + 1);
      if (through.length > 0) return through;
    }
    return [];
  };
  const resolveFunction = (file: string, name: string): FunctionLike[] => {
    const own = functions.get(file)?.get(name);
    if (own) return own;
    const imported = imports.get(file)?.get(name);
    return imported ? findFunction(imported.from, imported.name) : [];
  };

  const memo = new Map<ts.Node, Facts>();
  const factsOf = (node: FunctionLike, cls: string | null): Facts => {
    const known = memo.get(node);
    if (known) return known;
    const facts: Facts = { notFound: false, conflict: false, edges: [] };
    memo.set(node, facts);
    const file = node.getSourceFile().fileName;
    const scan = (child: ts.Node): void => {
      if (ts.isNewExpression(child) && ts.isIdentifier(child.expression)) {
        const name = child.expression.text;
        if (name === 'NotFoundException') facts.notFound = true;
        if (name === 'ConflictException') facts.conflict = true;
        if (name === 'HttpException') {
          const status = child.arguments?.[1]?.getText() ?? '';
          if (/^(?:404|HttpStatus\.NOT_FOUND)$/.test(status)) facts.notFound = true;
          if (/^(?:409|HttpStatus\.CONFLICT)$/.test(status)) facts.conflict = true;
        }
      }
      if (ts.isPropertyAccessExpression(child) && ts.isIdentifier(child.expression) && child.expression.text === 'HttpStatus') {
        if (child.name.text === 'NOT_FOUND') facts.notFound = true;
        if (child.name.text === 'CONFLICT') facts.conflict = true;
      }
      if (ts.isCallExpression(child)) {
        const callee = child.expression;
        const here = basename(file);
        if (ts.isIdentifier(callee)) {
          const opaque = unfollowedImports.get(file)?.get(callee.text);
          if (opaque === 'default import') facts.edges.push({ kind: 'unfollowed', form: opaque, where: `${here}: ${callee.text}()` });
          else facts.edges.push({ kind: 'function', name: callee.text, file });
        } else if (ts.isPropertyAccessExpression(callee)) {
          const target = callee.expression;
          if (ts.isIdentifier(target)) {
            const opaque = unfollowedImports.get(file)?.get(target.text);
            if (opaque === 'namespace import') facts.edges.push({ kind: 'unfollowed', form: opaque, where: `${here}: ${target.text}.${callee.name.text}()` });
            else if (classes.has(target.text) && classes.get(target.text)!.methods.has(callee.name.text)) {
              facts.edges.push({ kind: 'unfollowed', form: 'static method', where: `${here}: ${target.text}.${callee.name.text}()` });
            }
          } else if (cls !== null) {
            if (target.kind === ts.SyntaxKind.ThisKeyword) facts.edges.push({ kind: 'self', cls, name: callee.name.text });
            else if (ts.isPropertyAccessExpression(target) && target.expression.kind === ts.SyntaxKind.ThisKeyword) {
              facts.edges.push({ kind: 'service', cls, prop: target.name.text, name: callee.name.text });
            }
          }
        }
      }
      ts.forEachChild(child, scan);
    };
    scan(node.body ?? node);
    return facts;
  };

  const reaches = (handler: FunctionLike, cls: string): { notFound: boolean; conflict: boolean; unfollowed: Set<string> } => {
    const unfollowed = new Set<string>();
    const seen = new Set<ts.Node>();
    const queue: Array<[FunctionLike, string | null]> = [[handler, cls]];
    let notFound = false;
    let conflict = false;
    for (let next = queue.pop(); next !== undefined && !(notFound && conflict); next = queue.pop()) {
      const [node, owner] = next;
      if (seen.has(node)) continue;
      seen.add(node);
      const facts = factsOf(node, owner);
      notFound ||= facts.notFound;
      conflict ||= facts.conflict;
      for (const edge of facts.edges) {
        if (edge.kind === 'unfollowed') unfollowed.add(`${edge.form}  ${edge.where}`);
        else if (edge.kind === 'function') {
          for (const found of resolveFunction(edge.file, edge.name)) queue.push([found, null]);
        } else if (edge.kind === 'self') {
          const method = classes.get(edge.cls)?.methods.get(edge.name);
          if (method) queue.push([method, edge.cls]);
          else if (classes.get(edge.cls)?.base) unfollowed.add(`inherited method  ${edge.cls}.${edge.name}() (of ${classes.get(edge.cls)!.base})`);
        } else {
          const type = classes.get(edge.cls)?.props.get(edge.prop);
          const method = type && !NOT_FOLLOWED.has(type) ? classes.get(type)?.methods.get(edge.name) : undefined;
          if (method && type) queue.push([method, type]);
          else if (type && classes.get(type)?.base && !NOT_FOLLOWED.has(type)) unfollowed.add(`inherited method  ${type}.${edge.name}() (of ${classes.get(type)!.base})`);
        }
      }
    }
    return { notFound, conflict, unfollowed };
  };

  const notFound: string[] = [];
  const conflict: string[] = [];
  const handlers: string[] = [];
  const unfollowedBy: Array<{ handler: string; form: string }> = [];
  for (const controller of controllers) {
    for (const [name, method] of classes.get(controller)!.methods) {
      const decorators = ts.canHaveDecorators(method) ? (ts.getDecorators(method) ?? []) : [];
      if (!decorators.some((decorator) => HTTP_DECORATOR.test(decorator.expression.getText()))) continue;
      const answers = reaches(method, controller);
      const id = operationIdOf(controller, name);
      handlers.push(id);
      for (const form of [...answers.unfollowed].sort()) unfollowedBy.push({ handler: id, form });
      if (answers.notFound) notFound.push(id);
      if (answers.conflict) conflict.push(id);
    }
  }
  return { notFound: notFound.sort(), conflict: conflict.sort(), handlers: handlers.sort(), unfollowed: unfollowedBy };
}
