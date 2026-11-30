import type { PrismaClient } from '@prisma/client';
import { createTxMock, type TxMock } from '../../test/utils/prisma-mock';
import { CREATE_CHUNK, createRequirements, updateRequirements, type CreatedRequirement } from './requirement-writes';

const created = (n: number): CreatedRequirement => ({
  id: `id-${n}`,
  data: { schoolId: 's', academicYearId: 'y', studentGroupId: `g-${n}`, subjectId: 'sub', lessonsPerWeek: 1, minutesPerLesson: 60 },
});

/** A statement as it was sent: its text, its columns as arrays (the ids first, then the columns in the order of v's names), and the rest of its values. */
type Sent = { sql: string; values: unknown[][]; stamps: unknown[] };
const sentOf = (tx: TxMock): Sent[] =>
  tx.$executeRaw.mock.calls.map(([statement]) => {
    const { sql, values } = statement as { sql: string; values: unknown[] };
    return { sql, values: values.filter((value): value is unknown[] => Array.isArray(value)), stamps: values.filter((value) => !Array.isArray(value)) };
  });

describe('the writes of a requirements import', () => {
  let tx: TxMock;
  const client = () => tx as unknown as PrismaClient;
  beforeEach(() => {
    tx = createTxMock();
  });

  describe('the rows the file creates', () => {
    it('writes nothing for no rows', async () => {
      await createRequirements(client(), []);
      expect(tx.teachingRequirement.createMany).not.toHaveBeenCalled();
    });

    it('writes the rows in one statement with the ids it was given', async () => {
      await createRequirements(client(), [created(1), created(2)]);
      expect(tx.teachingRequirement.createMany).toHaveBeenCalledTimes(1);
      expect(tx.teachingRequirement.createMany.mock.calls[0]![0].data.map((row: { id: string }) => row.id)).toEqual(['id-1', 'id-2']);
    });

    it('cuts a big file into statements of CREATE_CHUNK rows, every row once and in order', async () => {
      const rows = Array.from({ length: 2.5 * CREATE_CHUNK }, (_, n) => created(n));
      await createRequirements(client(), rows);
      const calls = tx.teachingRequirement.createMany.mock.calls.map(([args]) => args.data as Array<{ id: string }>);
      expect(calls.map((data) => data.length)).toEqual([CREATE_CHUNK, CREATE_CHUNK, 0.5 * CREATE_CHUNK]);
      expect(calls.flat().map((row) => row.id)).toEqual(rows.map((row) => row.id));
    });
  });

  describe('the rows the file changes', () => {
    it('writes nothing for no rows', async () => {
      await updateRequirements(client(), []);
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });

    it('is one UPDATE for rows that set the same columns, however many, stamping updatedAt', async () => {
      await updateRequirements(
        client(),
        Array.from({ length: 300 }, (_, n) => ({ id: `r-${n}`, values: { lessonsPerWeek: 1 + (n % 4), minutesPerLesson: 60 } })),
      );
      const [only, ...rest] = sentOf(tx);
      expect(rest).toEqual([]);
      expect(only!.sql).toContain('UPDATE "TeachingRequirements" AS t');
      expect(only!.sql).toMatch(/"updatedAt" = (?:\?|\$\d+)::timestamptz/);
      expect(only!.sql).toContain('WHERE t."id" = v."id"');
      expect(only!.values[0]).toHaveLength(300);
      expect(only!.values[0]![5]).toBe('r-5');
    });

    it("stamps updatedAt with the API's clock at the write, as Prisma does, and never with the database's (now() is the start of the transaction)", async () => {
      const before = Date.now();
      await updateRequirements(client(), [{ id: 'a', values: { lessonsPerWeek: 2, minutesPerLesson: 60 } }]);
      const after = Date.now();
      const { sql, stamps } = sentOf(tx)[0]!;
      expect(sql).not.toMatch(/\bnow\(\)|clock_timestamp|CURRENT_TIMESTAMP/i);
      expect(stamps).toEqual([expect.any(Date)]);
      const at = (stamps[0] as Date).getTime();
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(after);
    });

    it('is one UPDATE for each set of columns, in the order the sets first came', async () => {
      await updateRequirements(client(), [
        { id: 'a', values: { lessonsPerWeek: 2, minutesPerLesson: 60, teacherId: 't1' } },
        { id: 'b', values: { lessonsPerWeek: 3, minutesPerLesson: 45 } },
        { id: 'c', values: { teacherId: 'ignored-order', minutesPerLesson: 50, lessonsPerWeek: 1 } },
      ]);
      const sent = sentOf(tx);
      expect(sent).toHaveLength(2);
      // a and c name the same columns, though not in the same order: one statement for the two.
      expect(sent[0]!.values[0]).toEqual(['a', 'c']);
      expect(sent[1]!.values[0]).toEqual(['b']);
    });

    it('names the columns in the statement, each as the array of its values by row, nulls kept', async () => {
      await updateRequirements(client(), [
        { id: 'a', values: { lessonsPerWeek: 2, minutesPerLesson: 60, teacherId: 't1', coTeacherId: null } },
        { id: 'b', values: { lessonsPerWeek: 3, minutesPerLesson: 45, teacherId: null, coTeacherId: 't2' } },
      ]);
      const { sql, values } = sentOf(tx)[0]!;
      expect(sql).toMatch(/AS v\("id","coTeacherId","lessonsPerWeek","minutesPerLesson","teacherId"\)/);
      expect(values).toEqual([['a', 'b'], [null, 't2'], [2, 3], [60, 45], ['t1', null]]);
    });

    it('sends a date as its day and a period left open as null, and a list of lengths as its minutes joined', async () => {
      await updateRequirements(client(), [
        { id: 'a', values: { lessonsPerWeek: 2, minutesPerLesson: 60, startDate: new Date('2096-09-01T00:00:00.000Z'), endDate: null, lessonLengths: [60, 40] } },
        { id: 'b', values: { lessonsPerWeek: 1, minutesPerLesson: 60, startDate: null, endDate: new Date('2097-01-15T00:00:00.000Z'), lessonLengths: [] } },
      ]);
      const { sql, values } = sentOf(tx)[0]!;
      expect(sql).toMatch(/AS v\("id","endDate","lessonLengths","lessonsPerWeek","minutesPerLesson","startDate"\)/);
      expect(values[1]).toEqual([null, '2097-01-15']);
      expect(values[2]).toEqual(['60,40', '']);
      expect(values[5]).toEqual(['2096-09-01', null]);
      // The empty string is the empty list, and a list comes back as ints.
      expect(sql).toContain(`COALESCE(string_to_array(NULLIF(v."lessonLengths", ''), ',')::int[], '{}'::int[])`);
    });

    it('casts a recurrence to its type, which the array of texts does not carry', async () => {
      await updateRequirements(client(), [{ id: 'a', values: { lessonsPerWeek: 1, minutesPerLesson: 60, recurrence: 'ODD_WEEKS' } }]);
      expect(sentOf(tx)[0]!.sql).toContain(`v."recurrence"::"LessonRecurrence"`);
    });

    it('leaves out a row that names no column the writer knows', async () => {
      await updateRequirements(client(), [{ id: 'a', values: {} }]);
      expect(tx.$executeRaw).not.toHaveBeenCalled();
    });
  });
});
