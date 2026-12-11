import * as path from 'node:path';
import { expect } from 'chai';
import * as fs from 'fs-extra';
import { cleanNameWithoutSpaceAndToLowerCase } from '../../../src/utils/utils';
import { exists, read, shell, temporaryDir } from '../helpers';

const tmp = temporaryDir();

describe('Additional documentation special characters in URLs (#424)', () => {
    describe('cleanNameWithoutSpaceAndToLowerCase', () => {
        it('should sanitize colons and spaces as in "Service: Ping"', () => {
            expect(cleanNameWithoutSpaceAndToLowerCase('Service: Ping')).to.equal('service-ping');
        });

        it('should sanitize URL and filename unsafe punctuation', () => {
            expect(cleanNameWithoutSpaceAndToLowerCase('API / Auth? #1 (v2)')).to.equal(
                'api-auth-1-v2'
            );
            expect(cleanNameWithoutSpaceAndToLowerCase("What's New?")).to.equal('whats-new');
        });

        it('should preserve existing slug behavior for plain titles', () => {
            expect(cleanNameWithoutSpaceAndToLowerCase('Big Introduction')).to.equal(
                'big-introduction'
            );
            expect(cleanNameWithoutSpaceAndToLowerCase('edit-level3')).to.equal('edit-level3');
        });
    });

    describe('CLI additional documentation generation', () => {
        const fixtureDir = `${tmp.name}-issue-424-src`;
        const includesDir = `${tmp.name}-issue-424-includes`;
        const distFolder = `${tmp.name}-issue-424-dist`;
        let menuFile: string;

        before(done => {
            tmp.create(fixtureDir);
            tmp.create(includesDir);
            tmp.create(distFolder);

            fs.writeFileSync(path.join(fixtureDir, 'app.ts'), `export class SampleClass {}\n`);
            fs.writeFileSync(
                path.join(fixtureDir, 'tsconfig.json'),
                JSON.stringify({
                    compilerOptions: { target: 'ES2022', module: 'ES2022' },
                    include: ['./*.ts']
                })
            );

            fs.writeFileSync(
                path.join(includesDir, 'service-ping-docs.md'),
                '# Service Ping\n\nPing documentation.\n'
            );
            fs.writeFileSync(
                path.join(includesDir, 'health-check.md'),
                '# Health Check\n\nHealth check documentation.\n'
            );
            fs.writeFileSync(
                path.join(includesDir, 'summary.json'),
                JSON.stringify([
                    {
                        title: 'Service: Ping',
                        file: 'service-ping-docs.md',
                        children: [
                            {
                                title: 'Health / Check?',
                                file: 'health-check.md'
                            }
                        ]
                    }
                ])
            );

            const ls = shell('node', [
                './bin/index-cli.js',
                '-p',
                path.join(fixtureDir, 'tsconfig.json'),
                '-d',
                distFolder,
                '--includes',
                includesDir,
                '--includesName',
                'Additional documentation'
            ]);

            if (ls.stderr.toString() !== '') {
                console.error(`shell error: ${ls.stderr.toString()}`);
                done(new Error(ls.stderr.toString()));
                return;
            }

            menuFile = read(`${distFolder}/js/menu-wc.js`);
            done();
        });

        after(() => {
            tmp.clean(fixtureDir);
            tmp.clean(includesDir);
            tmp.clean(distFolder);
        });

        it('should generate sanitized HTML file paths without special characters', () => {
            expect(exists(`${distFolder}/additional-documentation/service-ping.html`)).to.be.true;
            expect(exists(`${distFolder}/additional-documentation/service:-ping.html`)).to.be.false;
            expect(exists(`${distFolder}/additional-documentation/service-ping/health-check.html`))
                .to.be.true;
        });

        it('should link to sanitized URLs while keeping original display titles in the menu', () => {
            expect(menuFile).to.contain('href="additional-documentation/service-ping.html"');
            expect(menuFile).to.contain('Service: Ping');
            expect(menuFile).to.contain(
                'href="additional-documentation/service-ping/health-check.html"'
            );
            expect(menuFile).to.contain('Health / Check?');
        });
    });
});
