import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as ts from 'typescript';
import { pristine } from '../test/utils/pristine-source';

/*
 * AN EMBED OF A TABLE THAT MORE THAN ONE KEY REACHES NAMES ITS KEY.
 *
 * The web and the app read Supabase directly, and `room:Rooms(name)` asks PostgREST to follow "the" relationship from the
 * table above it to Rooms. With two foreign keys between the two there is no such one, and PostgREST answers PGRST201 for
 * the whole read: `Rooms!<the key's name>(name)` says which. A key is added in a migration and an API change, far from the
 * screen that reads the table, and no test of the screen meets PostgREST (the client is replaced). So the selects are read
 * here: every embed under `web/` and `mobile/` whose two tables have more than one relationship must name an existing key
 * between them. The keys are the migrations' (prisma/schema.prisma declares fewer relations than the database holds);
 * the tables and their primary keys are the schema's.
 *
 * NOT READ: a select after `.insert()`, `.update()` or `.rpc()`, on a builder kept in a variable, or from a string with
 * `as const` or a `${}` in it; and a hint that names a column or the joining table instead of the key, or an aggregate
 * such as `id.count()`. None of these passes in silence: the spec fails, as a string no read took or a hint that names no
 * key, and it is the spec that has to learn the form. Only `.ts` and `.tsx` are walked, and no test of theirs.
 *
 * It reads files and imports nothing from src/, so no slice of Stryker runs it.
 */

const ROOT = pristine(join(__dirname, '..'));

interface Key {
  /** The constraint's name, as Prisma writes it (or as `map:` says). */
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly columns: readonly string[];
}

interface Schema {
  readonly tables: ReadonlySet<string>;
  readonly keys: readonly Key[];
  /** The columns of each table's primary key: a table whose primary key holds two keys joins their tables (PostgREST). */
  readonly primary: ReadonlyMap<string, readonly string[]>;
}

const listOf = (inside: string): string[] => inside.split(',').map((part) => part.trim()).filter(Boolean);

function readSchema(text: string): Schema {
  const models = [...text.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)].map(([, model, body]) => ({
    model: model!,
    lines: body!.split('\n').map((line) => line.trim()).filter((line) => !line.startsWith('//')),
    table: /@@map\("([^"]+)"\)/.exec(body!)?.[1] ?? model!,
  }));
  const tableOf = new Map(models.map((entry) => [entry.model, entry.table]));
  const keys: Key[] = [];
  const primary = new Map<string, string[]>();
  for (const { lines, table } of models) {
    for (const line of lines) {
      const id = /^@@id\(\[([^\]]*)\]/.exec(line);
      if (id) primary.set(table, listOf(id[1]!));
      const single = /^(\w+)\s+\S+.*\s@id\b/.exec(line);
      if (single) primary.set(table, [single[1]!]);
      const relation = /^\w+\s+(\w+)\??\s+@relation\(.*\bfields: \[([^\]]*)\]/.exec(line);
      if (!relation) continue;
      const to = tableOf.get(relation[1]!);
      if (!to) throw new Error(`a relation of ${table} points at ${relation[1]}, which is no model`);
      const columns = listOf(relation[2]!);
      keys.push({ name: /\bmap: "([^"]+)"/.exec(line)?.[1] ?? `${table}_${columns.join('_')}_fkey`, from: table, to, columns });
    }
  }
  return { tables: new Set(tableOf.values()), keys, primary };
}

/** The foreign keys the migrations leave standing, replayed in order. */
function keysOfMigrations(texts: readonly string[]): Key[] {
  const keys = new Map<string, Key>();
  const clause = /DROP CONSTRAINT (?:IF EXISTS )?"(\w+)"|CONSTRAINT "(\w+)"\s+FOREIGN KEY\s*\(([^)]*)\)\s*REFERENCES\s+(?:"public"\.)?"(\w+)"/g;
  for (const text of texts) {
    for (const statement of text.replace(/--[^\n]*/g, '').split(';')) {
      const from = /\b(?:ALTER|CREATE) TABLE\s+(?:ONLY\s+)?"(\w+)"/.exec(statement)?.[1];
      if (!from) continue;
      for (const [, dropped, added, columns, to] of statement.matchAll(clause)) {
        // Postgres keeps 63 characters of a name, and PostgREST knows the key by what Postgres kept.
        const name = (dropped ?? added)!.slice(0, 63);
        if (dropped) keys.delete(name);
        else keys.set(name, { name, from, to: to!, columns: listOf(columns!).map((column) => column.replace(/"/g, '')) });
      }
    }
  }
  return [...keys.values()];
}

function migrations(): string[] {
  const dir = join(ROOT, 'prisma', 'migrations');
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
    .map((name) => readFileSync(join(dir, name, 'migration.sql'), 'utf8'));
}

/** The relationships PostgREST finds between two tables: the keys either way, and a table whose primary key holds a key to each. */
function relationships(schema: Schema, a: string, b: string): { readonly count: number; readonly names: readonly string[] } {
  const direct = schema.keys.filter((key) => (key.from === a && key.to === b) || (key.from === b && key.to === a));
  const joins = [...schema.primary].flatMap(([table, columns]) => {
    const held = (to: string): Key[] => schema.keys.filter((key) => key.from === table && key.to === to && key.columns.every((column) => columns.includes(column)));
    return table === a || table === b ? [] : held(a).flatMap((left) => held(b).filter((right) => right !== left).map(() => table));
  });
  return { count: direct.length + joins.length, names: direct.map((key) => key.name) };
}

interface Embed {
  readonly parent: string;
  readonly child: string;
  /** What follows `!` other than the join's kind: the key the embed names. */
  readonly hints: readonly string[];
}

/** The embeds of one select, each with the table it is embedded in. */
function embedsOf(table: string, select: string): Embed[] {
  const found: Embed[] = [];
  const parents = [table];
  let item = '';
  for (const char of select) {
    if (char === '(') {
      const [name, ...marks] = item.trim().replace(/^\.\.\./, '').split(':').pop()!.split('!').map((part) => part.trim());
      found.push({ parent: parents[parents.length - 1]!, child: name!, hints: marks.filter((mark) => mark !== 'inner' && mark !== 'left') });
      parents.push(name!);
      item = '';
    } else if (char === ')') {
      parents.pop();
      item = '';
    } else if (char === ',') item = '';
    else item += char;
  }
  return found;
}

function faultsOf(schema: Schema, embed: Embed): string | null {
  const { parent, child, hints } = embed;
  if (!schema.tables.has(child)) return `${parent} embeds ${child}, which is no table of the schema`;
  const { count, names } = relationships(schema, parent, child);
  if (count === 0) return `${parent} and ${child} have no key between them`;
  const unknown = hints.filter((hint) => !names.includes(hint));
  if (unknown.length > 0) return `${parent} → ${child}!${unknown.join('!')} names no key between them (${names.join(', ')})`;
  if (count > 1 && hints.length === 0) return `${parent} → ${child} has ${count} relationships: name the key, ${child}!<one of ${names.join(', ')}>`;
  return null;
}

interface Read {
  readonly file: string;
  readonly table: string;
  readonly select: string;
}

/**
 * Every select of one source with the table it reads: `.from('T').select(…)`, and `selectAll('T', columns, …)`, the web's
 * paged read of a whole table. A string is written out, joined with `+`, or a const of the same file.
 */
function readsOf(file: string, source: string, embed: RegExp): { reads: Read[]; unread: string[] } {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const consts = new Map<string, ts.Expression>();
  const reads: Read[] = [];
  const taken = new Set<ts.Node>();
  const text = (node: ts.Node | undefined, parts: ts.Node[]): string | null => {
    if (!node) return null;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      parts.push(node);
      return node.text;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const [left, right] = [text(node.left, parts), text(node.right, parts)];
      return left === null || right === null ? null : left + right;
    }
    return ts.isIdentifier(node) ? text(consts.get(node.text), parts) : null;
  };
  const declarations = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) consts.set(node.name.text, node.initializer);
    ts.forEachChild(node, declarations);
  };
  const add = (table: ts.Node | undefined, select: ts.Node | undefined): void => {
    const parts: ts.Node[] = [];
    const [from, columns] = [text(table, []), text(select, parts)];
    if (from === null || columns === null) return;
    reads.push({ file, table: from, select: columns });
    for (const part of parts) taken.add(part);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const called = node.expression;
      if (ts.isPropertyAccessExpression(called) && called.name.text === 'select') {
        const receiver = called.expression;
        if (ts.isCallExpression(receiver) && ts.isPropertyAccessExpression(receiver.expression) && receiver.expression.name.text === 'from') add(receiver.arguments[0], node.arguments[0]);
      }
      if (ts.isIdentifier(called) && called.text === 'selectAll') add(node.arguments[0], node.arguments[1]);
    }
    ts.forEachChild(node, visit);
  };
  declarations(sourceFile);
  visit(sourceFile);
  const unread = embeddingStrings(sourceFile, embed)
    .filter((node) => !taken.has(node))
    .map((node) => `${file}: ${node.getText(sourceFile).slice(0, 80)}`);
  return { reads, unread };
}

/** The strings of a source that embed a table of the schema: each must be one a read took. */
function embeddingStrings(sourceFile: ts.SourceFile, embed: RegExp): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && embed.test(node.getText(sourceFile))) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

const NOT_SOURCE = new Set(['node_modules', '.next', '.expo', 'coverage', 'dist', 'build', '__fixtures__', '__mocks__', 'e2e']);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return NOT_SOURCE.has(entry.name) ? [] : sources(full);
    return /\.tsx?$/.test(entry.name) && !/\.(test|spec)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

describe('an embed of a table that more than one key reaches names its key', () => {
  const schema: Schema = { ...readSchema(readFileSync(join(ROOT, 'prisma', 'schema.prisma'), 'utf8')), keys: keysOfMigrations(migrations()) };
  const embed = new RegExp(`\\b(${[...schema.tables].join('|')})(![\\w]+)*\\(`);
  const files = [...sources(join(ROOT, 'web')), ...sources(join(ROOT, 'mobile'))].map((file) => ({ file: relative(ROOT, file), source: readFileSync(file, 'utf8') }));
  const parsed = files.filter(({ source }) => /\.select\(|\bselectAll\b/.test(source) || embed.test(source)).map(({ file, source }) => ({ file, ...readsOf(file, source, embed) }));
  const embeds = parsed.flatMap(({ file, reads }) => reads.flatMap((read) => embedsOf(read.table, read.select).map((found) => ({ file, ...found }))));

  it('reads the embeds of the web and of the app (not an empty list that passes)', () => {
    const said = embeds.map((found) => `${found.file.split('/')[0]}: ${found.parent} → ${found.child}`);
    expect(said).toContain('mobile: CalendarLessonTeachers → CalendarLessons');
    expect(said).toContain('mobile: CalendarLessons → Rooms');
    expect(said).toContain('web: MasterLessons → MasterLessonGroups');
    expect(said).toContain('web: CalendarLessons → CalendarLessonTeachers');
    // Floors, not counts: a walk or a reader that loses part of the sources falls here.
    expect(files.length).toBeGreaterThan(1100);
    expect(parsed.flatMap(({ reads }) => reads).length).toBeGreaterThanOrEqual(40);
    expect(embeds.length).toBeGreaterThanOrEqual(14);
  });

  it('takes the keys the database holds, whether or not schema.prisma declares them', () => {
    // At least these two: a later key between the same tables is one more, and breaks nothing here.
    expect(relationships(schema, 'CalendarLessons', 'Rooms').names).toEqual(
      expect.arrayContaining(['CalendarLessons_roomId_schoolId_fkey', 'CalendarLessons_movedFromRoomId_schoolId_fkey']),
    );
    expect(relationships(schema, 'SubstitutePoolMembers', 'Users').names).toContain('SubstitutePoolMembers_createdByUserId_schoolId_fkey');
    expect(schema.keys.length).toBeGreaterThanOrEqual(500);
    // A longer name in a migration is cut by Postgres, and the hint has to be the cut one.
    expect(schema.keys.map((key) => key.name)).toContain('TimplanStatements_publicationId_academicYearId_asOfDate_schoolI');
    expect(Math.max(...schema.keys.map((key) => key.name.length))).toBe(63);
  });

  it('finds a table for every string that embeds one, so no embed goes unread', () => {
    expect(parsed.flatMap(({ unread }) => unread)).toEqual([]);
  });

  it('names an existing key wherever the two tables have more than one relationship', () => {
    const faults = embeds.flatMap((found) => {
      const fault = faultsOf(schema, found);
      return fault === null ? [] : [`${found.file}: ${fault}`];
    });
    expect(faults).toEqual([]);
  });

  describe('the check itself', () => {
    const one = readSchema(
      ['model Lesson {', '  id     String @id', '  roomId String?', '  room   Room?  @relation(fields: [roomId], references: [id])', '  @@map("Lessons")', '}', 'model Room {', '  id String @id', '  @@map("Rooms")', '}', ''].join('\n'),
    );
    const two = readSchema(
      [
        'model Lesson {',
        '  id      String @id',
        '  roomId  String?',
        '  wasId   String?',
        '  room    Room?  @relation(fields: [roomId], references: [id])',
        '  was     Room?  @relation("Was", fields: [wasId], references: [id])',
        '  @@map("Lessons")',
        '}',
        'model Room {',
        '  id String @id',
        '  @@map("Rooms")',
        '}',
        '',
      ].join('\n'),
    );
    const said = (schema: Schema, select: string): (string | null)[] => embedsOf('Lessons', select).map((found) => faultsOf(schema, found));

    it('asks no name of one key, and asks it as soon as there is a second', () => {
      expect(said(one, 'id, room:Rooms(name)')).toEqual([null]);
      expect(said(two, 'id, room:Rooms(name)')).toEqual([expect.stringContaining('name the key')]);
      expect(said(two, 'id, room:Rooms!Lessons_roomId_fkey(name)')).toEqual([null]);
      expect(said(two, 'id, room:Rooms!Lessons_roomId_fkey!inner(name)')).toEqual([null]);
    });

    it('refuses a name that is no key between the two', () => {
      expect(said(one, 'room:Rooms!Lessons_room_fkey(name)')).toEqual([expect.stringContaining('names no key')]);
      expect(said(two, 'room:Rooms!inner(name)')).toEqual([expect.stringContaining('name the key')]);
    });

    it('counts a table whose primary key holds a key to each as one more relationship', () => {
      const joined = readSchema(
        [
          'model A {', '  id String @id', '  b  B?     @relation(fields: [id], references: [id])', '}',
          'model B {', '  id String @id', '}',
          'model J {', '  aId String', '  bId String', '  a   A      @relation(fields: [aId], references: [id])', '  b   B      @relation(fields: [bId], references: [id])', '  @@id([aId, bId])', '}',
          '',
        ].join('\n'),
      );
      expect(relationships(joined, 'A', 'B').count).toBe(2);
    });

    it('reads a select from its chain, from selectAll and from a const of the file', () => {
      const { reads } = readsOf(
        'probe.ts',
        ["const COLUMNS = 'id, room:Rooms(name)';", "client.from('Lessons').select(COLUMNS);", "selectAll<Row>('Rooms', 'id, ' + 'name', 'name');", "input.select();"].join('\n'),
        /\bRooms\(/,
      );
      expect(reads.map((read) => `${read.table}: ${read.select}`)).toEqual(['Lessons: id, room:Rooms(name)', 'Rooms: id, name']);
    });

    it('says which embed no read took, also when the same text is read elsewhere in the file', () => {
      const { unread } = readsOf(
        'probe.ts',
        [
          "client.from('Lessons').select('room:Rooms(name)');",
          "client.rpc('next').select('room:Rooms(name)');",
          "client.from(table).select('id, room:Rooms(name)');",
          "client.from('Lessons').select(`id, room:Rooms(${columns})`);",
        ].join('\n'),
        /\bRooms\(/,
      );
      expect(unread).toEqual(["probe.ts: 'room:Rooms(name)'", "probe.ts: 'id, room:Rooms(name)'", 'probe.ts: `id, room:Rooms(${columns})`']);
    });
  });
});
