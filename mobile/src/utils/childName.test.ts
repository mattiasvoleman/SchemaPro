import { nameAmong } from './childName';

const child = (id: string, firstName: string, lastName: string) => ({ id, firstName, lastName });

describe("the name of a child among a guardian's children", () => {
  const ella = child('1', 'Ella', 'Nord');
  const bo = child('2', 'Bo', 'Nord');

  it('is the first name where no other has it', () => {
    expect(nameAmong(ella, [ella, bo])).toBe('Ella');
    expect(nameAmong(ella, [ella])).toBe('Ella');
  });

  it('is the whole name where another has the same first name, for each of them', () => {
    const all = [ella, bo, child('3', 'Ella', 'Berg')];
    expect(all.map((one) => nameAmong(one, all))).toEqual(['Ella Nord', 'Bo', 'Ella Berg']);
  });

  it('takes two spellings that differ in capitals as the same first name', () => {
    expect(nameAmong(ella, [ella, child('3', 'ELLA', 'Berg')])).toBe('Ella Nord');
  });

  it('gives two with the same first and last name the same name: the list has nothing to tell them apart by', () => {
    const twin = child('3', 'Ella', 'Nord');
    expect([nameAmong(ella, [ella, twin]), nameAmong(twin, [ella, twin])]).toEqual(['Ella Nord', 'Ella Nord']);
  });
});
