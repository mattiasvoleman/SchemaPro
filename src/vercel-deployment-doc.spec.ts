import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * docs/DEPLOYMENT.md §6 is where an operator learns how to tell that `main` was deployed after a merge, because
 * web/vercel.json switches previews off for `claude/**` and the one branch it must never touch is `main`. If the
 * paragraph loses the check or the way back, the next person who finds `main` undeployed has neither.
 */
const guide = readFileSync(join(__dirname, '..', 'docs', 'DEPLOYMENT.md'), 'utf8');
const start = guide.indexOf('## 6. Deploy the web app');
const section = guide.slice(start, guide.indexOf('\n## 7. ', start)).replace(/\s+/g, ' ');

describe('DEPLOYMENT.md §6 on previews and the deployment limit', () => {
  it('names the file, the setting and the pattern it holds', () => {
    expect(start).toBeGreaterThan(-1);
    expect(section).toContain('`web/vercel.json`');
    expect(section).toContain('`git.deploymentEnabled`');
    expect(section).toContain('`claude/**`');
  });

  it('says that no status at all on a merge commit of main is not the limit, and what to do', () => {
    expect(section).toMatch(/No status at all is neither/);
    expect(section).toMatch(/Remove `web\/vercel\.json` in a new merge/);
    expect(section).toMatch(/Create Deployment, branch `main`/);
  });

  it('says that a refused deployment of main was not tried again', () => {
    expect(section).toMatch(/Vercel did not try it again/);
  });
});
