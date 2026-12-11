import * as path from 'node:path';
import { expect } from 'chai';
import * as fs from 'fs-extra';
import { read, shell, temporaryDir } from '../helpers';

const tmp = temporaryDir();

describe('CLI JSON export - root class-level jsdoctags (#1566)', () => {
    const fixtureDir = `${tmp.name}-issue-1566-src`;
    const distFolder = `${tmp.name}-issue-1566-dist`;
    let docJson: any;

    before(done => {
        tmp.create(fixtureDir);
        tmp.create(distFolder);

        fs.writeFileSync(
            path.join(fixtureDir, 'sample.ts'),
            `import { Injectable, Pipe, PipeTransform } from '@angular/core';

/**
 * A plain model class.
 * @category Models
 * @tags core, shared
 */
export class TaggedModel {}

/**
 * A plain class with a description but no JSDoc tags.
 */
export class PlainDescriptionModel {}

/**
 * A tagged service.
 * @category Services
 */
@Injectable()
export class TaggedService {}

/**
 * A tagged pipe.
 * @category Pipes
 */
@Pipe({ name: 'tagged' })
export class TaggedPipe implements PipeTransform {
    transform(value: string): string {
        return value;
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
            '-e',
            'json',
            '-d',
            distFolder
        ]);

        if (ls.stderr.toString() !== '') {
            console.error(`shell error: ${ls.stderr.toString()}`);
            done(new Error(ls.stderr.toString()));
            return;
        }

        docJson = JSON.parse(read(`${distFolder}/documentation.json`));
        done();
    });

    after(() => {
        tmp.clean(fixtureDir);
        tmp.clean(distFolder);
    });

    it('should preserve root-level jsdoctags on plain classes', () => {
        const cls = docJson.classes.find((c: any) => c.name === 'TaggedModel');
        expect(cls).to.exist;
        expect(cls.jsdoctags).to.be.an('array').with.lengthOf(2);
        expect(cls.jsdoctags[0].tagName.escapedText).to.equal('category');
        expect(cls.jsdoctags[0].comment).to.contain('Models');
        expect(cls.jsdoctags[1].tagName.escapedText).to.equal('tags');
        expect(cls.jsdoctags[1].comment).to.contain('core, shared');
    });

    it('should not emit jsdoctags when a class JSDoc has no tags', () => {
        const cls = docJson.classes.find((c: any) => c.name === 'PlainDescriptionModel');
        expect(cls).to.exist;
        expect(cls.jsdoctags).to.be.undefined;
    });

    it('should preserve root-level jsdoctags on injectables', () => {
        const svc = docJson.injectables.find((i: any) => i.name === 'TaggedService');
        expect(svc).to.exist;
        expect(svc.jsdoctags).to.be.an('array').with.lengthOf(1);
        expect(svc.jsdoctags[0].tagName.escapedText).to.equal('category');
        expect(svc.jsdoctags[0].comment).to.contain('Services');
    });

    it('should preserve root-level jsdoctags on pipes', () => {
        const pipe = docJson.pipes.find((p: any) => p.name === 'TaggedPipe');
        expect(pipe).to.exist;
        expect(pipe.jsdoctags).to.be.an('array').with.lengthOf(1);
        expect(pipe.jsdoctags[0].tagName.escapedText).to.equal('category');
        expect(pipe.jsdoctags[0].comment).to.contain('Pipes');
    });
});
