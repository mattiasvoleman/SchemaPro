import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import * as ts from 'typescript';
import { pristine } from '../../test/utils/pristine-source';

/*
 * *Ångra allt* RESTORES ONLY WHILE THE YEAR HOLDS WHAT THE RUN LEFT, and what "holds" means is grundschemaState (calendar/grundschema-state.ts). A restore that wrote something
 * the state does not look at would take a colleague's change away without a word, so this spec holds the state to the version: every field a version's lesson carries is
 * in the state, the state leaves out only the two stamps and the calendar note, and a restore writes nothing of the grundschema beside the three tables the state reads.
 *
 * The source is read, and nothing of it imported, so that no mutation run takes this spec.
 */

const SRC = pristine(join(__dirname, '..'));
const read = (path: string): string => readFileSync(join(SRC, path), 'utf8');
const parse = (path: string) => ts.createSourceFile(path, read(path), ts.ScriptTarget.Latest, true);

function fieldsOfInterface(path: string, name: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === name) {
      for (const member of node.members) found.push(member.name!.getText());
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(path));
  expect(found.length).toBeGreaterThan(0);
  return found;
}

const VERSIONS = 'calendar/schedule-versions.service.ts';
const STATE = 'calendar/grundschema-state.ts';
/** The stamps the state leaves out: a write that changed nothing else has changed nothing the school sees. */
const STAMPS = ['updatedAt', 'createdAt'];
/** And the note of what a lesson on the tray may keep of its calendar (tray-rows.ts): no part of the timetable, and a publication ends it, which must not stand in the way of *Ångra allt*. */
const CALENDAR_NOTE = 'trayRows';
const columns = Prisma.dmmf.datamodel.models.find((model) => model.name === 'MasterLesson')!.fields.filter((field) => field.kind !== 'object').map((field) => field.name);

describe('the state Ångra allt compares covers everything a restore writes', () => {
  it('reads every column of a lesson but the two stamps and the calendar note, with its extra classes and named pupils', () => {
    const source = read(STATE);
    const row = source.slice(source.indexOf('function lessonRows'));
    expect(row).toContain("to_jsonb(m) - 'updatedAt' - 'createdAt' - 'trayRows'");
    // Nothing else is taken out of the row.
    expect(row.match(/- '\w+'/g)).toEqual(["- 'updatedAt'", "- 'createdAt'", `- '${CALENDAR_NOTE}'`]);
    expect(row).toContain('"MasterLessonGroups"');
    expect(row).toContain('"MasterLessonStudents"');
  });

  it('holds every field of a version’s lesson, so that a new field fails here until it is in the state', () => {
    /** The fields that are not a column of the lesson, and where the state reads them. `removed` is Ta bort i mängd's alone: no version a run saves carries it. */
    const elsewhere: Record<string, string> = { extraGroupIds: 'MasterLessonGroups', studentIds: 'MasterLessonStudents', removed: 'no field of a run’s version', calendarWeeks: 'not of the lesson: the weeks it had rows when the version was saved, which a restore reads and never writes' };
    const fields = fieldsOfInterface(VERSIONS, 'VersionLesson');
    const uncovered = fields.filter((field) => !columns.includes(field) && !(field in elsewhere));
    expect(uncovered).toEqual([]);
    expect(fields.filter((field) => STAMPS.includes(field))).toEqual([]);
  });

  it('writes over a lesson only columns of the lesson', () => {
    const written = fieldsOfInterface(VERSIONS, 'LessonColumns');
    expect(written.filter((field) => !columns.includes(field) || STAMPS.includes(field))).toEqual([]);
  });

  it('writes no table of the grundschema beside the three the state reads; the calendar is guarded apart, by the Direkt question', () => {
    const writes = new Set<string>();
    // The rows' teachers are written through lesson-teacher-rows.ts, as a publication's are.
    for (const path of [VERSIONS, 'calendar/restore-calendar.ts', 'calendar/restore-halves.ts', 'calendar/lesson-teacher-rows.ts']) {
      const source = read(path);
      for (const match of source.matchAll(/\btx\.(\w+)\.(?:create|createMany|update|updateMany|delete|deleteMany|upsert)\b/g)) writes.add(match[1]!);
      for (const match of source.matchAll(/(?:INSERT INTO|UPDATE|DELETE FROM) "(\w+)"/g)) writes.add(match[1]!);
    }
    expect([...writes].sort()).toEqual(
      [
        // What the state reads.
        'MasterLessons',
        'masterLesson',
        'masterLessonGroup',
        'masterLessonStudent',
        // The versions themselves and the log: no part of the timetable.
        'scheduleChangeLog',
        'scheduleVersion',
        // The published calendar, which RESTORE_LOSES_HAND_WORK asks about (Direkt).
        'CalendarLessonTeachers',
        'CalendarLessons',
        'calendarLesson',
      ].sort(),
    );
    // Neither a parallel block (which the requirements carry) nor a lunch is part of a version: a restore does not write them.
    expect([...writes].filter((name) => /lunch|block|requirement/i.test(name))).toEqual([]);
  });
});
