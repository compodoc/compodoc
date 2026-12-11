import * as path from 'node:path';
import { expect } from 'chai';
import * as fs from 'fs-extra';
import { read, shell, temporaryDir } from '../helpers';

const tmp = temporaryDir();

describe('CLI generation - getter @example block (#1780)', () => {
    const fixtureDir = `${tmp.name}-issue-1780-src`;
    const distFolder = `${tmp.name}-issue-1780-dist`;
    let serviceHtml: string;

    before(done => {
        tmp.create(fixtureDir);
        tmp.create(distFolder);

        fs.writeFileSync(
            path.join(fixtureDir, 'sample.service.ts'),
            `import { Injectable } from '@angular/core';

@Injectable()
export class SampleService {
    private value = 1;

    /**
     * Returns a label for the value
     * @example
     * \`\`\`typescript
     * service.label // => "one"
     * \`\`\`
     */
    public get label(): string {
        return this.value === 1 ? 'one' : 'other';
    }

    /**
     * Updates the numeric value
     * @example
     * \`\`\`typescript
     * service.label = 'two';
     * \`\`\`
     */
    public set label(next: string) {
        this.value = next === 'one' ? 1 : 2;
    }
}
`
        );

        fs.writeFileSync(
            path.join(fixtureDir, 'tsconfig.json'),
            JSON.stringify({
                compilerOptions: {
                    experimentalDecorators: true,
                    target: 'ES2022',
                    module: 'ES2022'
                },
                include: ['./*.ts']
            })
        );

        const ls = shell('node', [
            './bin/index-cli.js',
            '-p',
            path.join(fixtureDir, 'tsconfig.json'),
            '-d',
            distFolder,
            '--disableSourceCode'
        ]);

        if (ls.stderr.toString() !== '') {
            console.error(`shell error: ${ls.stderr.toString()}`);
            done(new Error(ls.stderr.toString()));
            return;
        }

        serviceHtml = read(`${distFolder}/injectables/SampleService.html`);
        done();
    });

    after(() => {
        tmp.clean(fixtureDir);
        tmp.clean(distFolder);
    });

    it('should render the getter @example only once without escaped HTML', () => {
        const accessorsStart = serviceHtml.indexOf('data-compodoc="block-accessors"');
        expect(accessorsStart).to.be.greaterThan(-1);
        const accessorsSection = serviceHtml.slice(accessorsStart);

        const getterExampleMatches = accessorsSection.match(/service\.label \/\/ =&gt;/g) || [];
        expect(getterExampleMatches.length).to.equal(1);

        expect(accessorsSection).not.to.contain('&lt;b&gt;Example :&lt;/b&gt;');
        expect(accessorsSection).not.to.contain('&lt;pre class=&quot;line-numbers&quot;&gt;');
    });

    it('should render the setter @example only once', () => {
        const accessorsStart = serviceHtml.indexOf('data-compodoc="block-accessors"');
        const accessorsSection = serviceHtml.slice(accessorsStart);

        const setterExampleMatches = accessorsSection.match(/service\.label = /g) || [];
        expect(setterExampleMatches.length).to.equal(1);
    });
});
