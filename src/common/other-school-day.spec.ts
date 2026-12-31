import { createTxMock } from '../../test/utils/prisma-mock';
import { readElsewhere, schoolNames } from './other-school-day';

const TZ = 'Europe/Stockholm';
const wall = (value: string) => new Date(`1970-01-01T${value}:00.000Z`);
const row = (over: Record<string, unknown> = {}) => ({
  date: '2027-03-22',
  teacher_id: 't1',
  school: 'Norraskolan',
  start_time: wall('10:00'),
  end_time: wall('11:00'),
  travel_minutes: null,
  ...over,
});

const read = async (rows: unknown[], dates: string[] = ['2027-03-22']) => {
  const tx = createTxMock();
  tx.$queryRaw.mockResolvedValue(rows);
  return { tx, out: await readElsewhere(tx as never, dates, TZ) };
};

describe('readElsewhere', () => {
  it('asks once for all the dates, and nothing for none', async () => {
    const two = await read([], ['2027-03-22', '2027-03-29']);
    expect(two.tx.$queryRaw).toHaveBeenCalledTimes(1);
    const none = await read([row()], []);
    expect(none.tx.$queryRaw).not.toHaveBeenCalled();
    expect(none.out.size).toBe(0);
  });

  it('lifts the school’s clock into instants on each side of the change to summer time', async () => {
    const { out } = await read([row(), row({ date: '2027-03-29' })], ['2027-03-22', '2027-03-29']);
    expect(out.get('2027-03-22')!.get('t1')).toEqual([{ start: Date.parse('2027-03-22T09:00:00Z'), end: Date.parse('2027-03-22T10:00:00Z'), school: 'Norraskolan' }]);
    expect(out.get('2027-03-29')!.get('t1')).toEqual([{ start: Date.parse('2027-03-29T08:00:00Z'), end: Date.parse('2027-03-29T09:00:00Z'), school: 'Norraskolan' }]);
  });

  it('counts the walk between the schools on both sides', async () => {
    const { out } = await read([row({ travel_minutes: 20 })]);
    expect(out.get('2027-03-22')!.get('t1')).toEqual([{ start: Date.parse('2027-03-22T08:40:00Z'), end: Date.parse('2027-03-22T10:20:00Z'), school: 'Norraskolan' }]);
  });

  it('keeps each teacher’s times apart, and takes no row without a teacher', async () => {
    const { out } = await read([row(), row({ teacher_id: 't2' }), row({ school: 'Älvskolan' }), {}]);
    expect([...out.get('2027-03-22')!.keys()].sort()).toEqual(['t1', 't2']);
    expect(out.get('2027-03-22')!.get('t1')!.map((one) => one.school)).toEqual(['Norraskolan', 'Älvskolan']);
  });

  it('names each school once, in Swedish order', () => {
    const at = (school: string) => ({ start: 0, end: 1, school });
    expect(schoolNames([at('Östra skolan'), at('Älvskolan'), at('Östra skolan'), at('Bergaskolan')])).toBe('Bergaskolan, Älvskolan, Östra skolan');
  });
});
