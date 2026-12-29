import type * as Web from '../../web/lib/teacher-handover-types';
import type { HandoverPostView } from '../optimization/interfaces/week-check.interface';
import type { HandoverRead, HandoverRunView, Staying } from './teacher-handover.job';
import type { HandoverChange, HandoverPreview } from './teacher-handover.service';

/*
 * The web's types of the handover's answers, held to the gateway's by the compiler (`tsc -p test/tsconfig.json`, which CI's API job runs): each function compiles only while
 * what the gateway sends has every field the web reads, of a type the web knows. A value added to a union here, a status or a conflict kind, fails to compile there.
 */
const preview = (sent: HandoverPreview): Web.HandoverPreviewView => sent;
const run = (sent: HandoverRunView): Web.HandoverRunData => sent;
const read = (sent: HandoverRead): Web.HandoverReadData => sent;
const staying = (sent: Staying): Web.HandoverStaying => sent;
const change = (sent: HandoverChange): Web.HandoverChangeView => sent;
const upcoming = (sent: HandoverPostView): Web.HandoverUpcomingPost => sent;

describe('the web’s types of the handover’s answers', () => {
  it('are compiled against the gateway’s', () => {
    expect([preview, run, read, staying, change, upcoming]).toHaveLength(6);
  });
});
