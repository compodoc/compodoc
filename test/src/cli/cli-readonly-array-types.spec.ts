import { expect } from 'chai';
import * as fs from 'fs-extra';
import * as os from 'os';
import * as path from 'path';
import { shell } from '../helpers';

describe('CLI readonly array types in method signatures', () => {
    const projectRoot = path.join(os.tmpdir(), `compodoc.readonly-array-types.${process.pid}`);
    const distFolder = path.join(projectRoot, 'documentation');
    let argumentTypes: Record<string, string>;

    before(() => {
        fs.removeSync(projectRoot);
        fs.ensureDirSync(path.join(projectRoot, 'src'));
        fs.writeFileSync(
            path.join(projectRoot, 'tsconfig.json'),
            JSON.stringify({ include: ['src/**/*.ts'] })
        );
        fs.writeFileSync(
            path.join(projectRoot, 'src/foo.service.ts'),
            `import { Injectable } from '@angular/core';

export class Foo {}

@Injectable()
export class FooService {
    public readonlyArray(values: readonly string[]): void {}
    public readonlyArrayOfClass(values: readonly Foo[]): void {}
    public readonlyArrayInUnion(values: readonly Foo[] | undefined | null): void {}
    public readonlyTuple(values: readonly [string, number]): void {}
}
`
        );

        const ls = shell(
            'node',
            [
                path.resolve('./bin/index-cli.js'),
                '-p',
                'tsconfig.json',
                '-d',
                'documentation',
                '-e',
                'json',
                '--silent'
            ],
            { cwd: projectRoot }
        );
        if (ls.status !== 0) {
            throw new Error(`compodoc failed: ${ls.stderr.toString()}`);
        }

        const documentation = fs.readJsonSync(path.join(distFolder, 'documentation.json'));
        argumentTypes = {};
        for (const method of documentation.injectables[0].methods) {
            argumentTypes[method.name] = method.args[0].type;
        }
    });

    after(() => {
        fs.removeSync(projectRoot);
    });

    it('should keep readonly arrays of primitives', () => {
        expect(argumentTypes.readonlyArray).to.equal('readonly string[]');
    });

    it('should keep readonly arrays of classes', () => {
        expect(argumentTypes.readonlyArrayOfClass).to.equal('readonly Foo[]');
    });

    it('should keep readonly arrays in union types', () => {
        expect(argumentTypes.readonlyArrayInUnion).to.equal('readonly Foo[] | undefined | null');
    });

    it('should keep readonly tuples', () => {
        expect(argumentTypes.readonlyTuple).to.equal('readonly [string, number]');
    });
});
