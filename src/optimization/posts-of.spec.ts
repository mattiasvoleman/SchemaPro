// FIRST, as the built application reads it (see optimization-module.di.spec.ts). Kept first on purpose.
import { MasterLessonsService } from '../calendar/master-lessons.service';
import { OptimizationProxyService, type AnonMaps } from './optimization-proxy.service';

void MasterLessonsService;

/** The posts behind the payload's anonymous ids, for Kontrollera veckan's list of where a teacher of their own is needed (omgång 20, T1). */
describe('OptimizationProxyService.postsOf', () => {
  const maps = {
    requirementAnonMap: new Map([
      ['real-1', 'anon-1'],
      ['real-2', 'anon-2'],
    ]),
    nameById: new Map([['real-1', 'Spanska för SpA']]),
  } as unknown as AnonMaps;

  it('answers the school\'s id and name, and leaves out an id that is no post and a post with no name', () => {
    const posts = OptimizationProxyService.prototype.postsOf.call(undefined, ['anon-1', 'anon-2', 'anon-unknown'], maps);
    expect([...posts]).toEqual([['anon-1', { id: 'real-1', name: 'Spanska för SpA' }]]);
  });
});
