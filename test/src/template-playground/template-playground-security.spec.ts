import * as fs from 'fs-extra';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { expect } from 'chai';
import * as request from 'supertest';
import { TemplatePlaygroundServer } from '../../../src/template-playground/template-playground-server';

function rawHttpRequest(
    port: number,
    options: {
        method?: string;
        path: string;
        headers?: Record<string, string>;
        body?: string;
    }
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                hostname: '127.0.0.1',
                port,
                method: options.method || 'GET',
                path: options.path,
                headers: options.headers || {}
            },
            res => {
                const chunks: Buffer[] = [];
                res.on('data', chunk => chunks.push(Buffer.from(chunk)));
                res.on('end', () => {
                    resolve({
                        statusCode: res.statusCode || 0,
                        headers: res.headers,
                        body: Buffer.concat(chunks).toString('utf8')
                    });
                });
            }
        );
        req.on('error', reject);
        if (options.body) {
            req.write(options.body);
        }
        req.end();
    });
}

describe('TemplatePlaygroundServer Security Hardening (#1785)', () => {
    let server: TemplatePlaygroundServer;
    let testDir: string;
    let outsideDir: string;
    let originalCwd: string;
    let boundPort: number;

    beforeEach(async function () {
        this.timeout(15000);

        originalCwd = process.cwd();
        const uniqueSuffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
        testDir = path.join(os.tmpdir(), `compodoc-pg-sec-${uniqueSuffix}`);
        outsideDir = path.join(os.tmpdir(), `compodoc-pg-outside-${uniqueSuffix}`);

        await fs.ensureDir(testDir);
        await fs.ensureDir(outsideDir);
        await fs.writeFile(path.join(outsideDir, 'sentinel.txt'), 'OUTSIDE_SENTINEL_SECRET');
        await fs.writeFile(path.join(outsideDir, 'sentinel.hbs'), 'OUTSIDE_HBS_SECRET');

        // Create test playground-demo project
        const playgroundDemoDir = path.join(testDir, 'src', 'playground-demo');
        await fs.ensureDir(path.join(playgroundDemoDir, 'src', 'app'));
        await fs.writeFile(
            path.join(playgroundDemoDir, 'tsconfig.json'),
            JSON.stringify({ compilerOptions: { target: 'es2015' }, include: ['src/**/*'] })
        );
        await fs.writeFile(
            path.join(playgroundDemoDir, 'src', 'app', 'app.component.ts'),
            'export class AppComponent {}'
        );

        // Create test templates in both src/templates and dist/templates/partials
        const templatesDir = path.join(testDir, 'src', 'templates');
        await fs.ensureDir(path.join(templatesDir, 'partials'));
        await fs.writeFile(
            path.join(templatesDir, 'page.hbs'),
            '<html><body>{{content}}</body></html>'
        );
        await fs.writeFile(
            path.join(templatesDir, 'partials', 'component.hbs'),
            '<div>{{component.name}}</div>'
        );

        const distPartialsDir = path.join(testDir, 'dist', 'templates', 'partials');
        await fs.ensureDir(distPartialsDir);
        await fs.writeFile(
            path.join(distPartialsDir, 'component.hbs'),
            '<div>dist component</div>'
        );

        // Create minimal static resources
        const resourcesDir = path.join(testDir, 'src', 'resources');
        await fs.ensureDir(path.join(resourcesDir, 'template-playground-app'));
        await fs.writeFile(
            path.join(resourcesDir, 'template-playground-app', 'index.html'),
            '<html><body>Playground</body></html>'
        );

        process.chdir(testDir);

        server = new TemplatePlaygroundServer(0);
        await server.start();
        const httpServer = server.getHttpServer();
        const addr = httpServer.address();
        boundPort = typeof addr === 'object' && addr ? addr.port : 3001;
    });

    afterEach(async function () {
        this.timeout(10000);

        if (server) {
            await server.stop();
        }

        process.chdir(originalCwd);
        await fs.remove(testDir);
        await fs.remove(outsideDir);
    });

    describe('1. Command Injection, Config Allowlist, Loopback Bind & CORS', () => {
        it('should bind HTTP server to 127.0.0.1 by default', () => {
            const addr = server.getHttpServer().address();
            expect(addr).to.be.an('object');
            expect(addr.address).to.equal('127.0.0.1');
        });

        it('should not emit wildcard Access-Control-Allow-Origin and should allow loopback origin matching bound port', async () => {
            const noOriginRes = await request(server.getHttpServer()).get('/').expect(200);
            expect(noOriginRes.headers['access-control-allow-origin']).to.be.undefined;

            const loopbackOrigin = `http://127.0.0.1:${boundPort}`;
            const allowedRes = await request(server.getHttpServer())
                .post('/api/session')
                .set('Origin', loopbackOrigin)
                .expect(200);
            expect(allowedRes.headers['access-control-allow-origin']).to.equal(loopbackOrigin);

            const localhostOrigin = `http://localhost:${boundPort}`;
            const localhostRes = await request(server.getHttpServer())
                .post('/api/session')
                .set('Origin', localhostOrigin)
                .expect(200);
            expect(localhostRes.headers['access-control-allow-origin']).to.equal(localhostOrigin);
        });

        it('should reject cross-origin state-changing requests and DNS-rebinding Host headers with 403', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;

            const badOrigins = [
                'https://evil.example',
                'http://evil.example:3001',
                `http://localhost.evil.example:${boundPort}`,
                `http://127.0.0.1:${boundPort + 1}`,
                'null'
            ];

            for (const badOrigin of badOrigins) {
                const res = await request(server.getHttpServer())
                    .post(`/api/session/${sessionId}/config`)
                    .set('Origin', badOrigin)
                    .send({ config: { hideGenerator: true } });

                expect(res.status, `Origin ${badOrigin} should be rejected`).to.equal(403);
                expect(res.headers['access-control-allow-origin']).to.be.undefined;
            }

            const preflightRes = await request(server.getHttpServer())
                .options(`/api/session/${sessionId}/config`)
                .set('Origin', 'https://evil.example');
            expect(preflightRes.status).to.equal(403);
            expect(preflightRes.headers['access-control-allow-origin']).to.be.undefined;

            const rebindRes = await rawHttpRequest(boundPort, {
                method: 'POST',
                path: '/api/session',
                headers: {
                    Host: `attacker.example:${boundPort}`
                }
            });
            expect(rebindRes.statusCode).to.equal(403);
        });

        it('should allow valid safe playground config keys and reject dangerous path/network/CLI options', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;

            // Valid safe config update
            const okRes = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/config`)
                .send({
                    config: {
                        name: 'Demo-App Documentation',
                        theme: 'material',
                        language: 'fr-FR',
                        base: '/docs/',
                        hideGenerator: true,
                        disableGraph: true,
                        maxSearchResults: 25,
                        toggleMenuItems: '["modules","components"]',
                        navTabConfig: '[{"id":"info","label":"Overview"}]'
                    }
                })
                .expect(200);

            expect(okRes.body.success).to.be.true;
            expect(okRes.body.config.theme).to.equal('material');
            expect(okRes.body.config.language).to.equal('fr-FR');
            expect(okRes.body.config.hideGenerator).to.equal(true);

            // Disallowed / dangerous keys must be rejected
            const disallowedConfigs: Record<string, unknown>[] = [
                { output: outsideDir },
                { includes: outsideDir },
                { tsconfig: path.join(outsideDir, 'tsconfig.json') },
                { assetsFolder: outsideDir },
                { extTheme: path.join(outsideDir, 'theme.css') },
                { customFavicon: path.join(outsideDir, 'fav.ico') },
                { customLogo: path.join(outsideDir, 'logo.png') },
                { unitTestCoverage: path.join(outsideDir, 'cov.json') },
                { serve: true },
                { open: true },
                { watch: true },
                { port: 9999 },
                { hostname: '0.0.0.0' },
                { templates: outsideDir },
                { config: path.join(outsideDir, '.compodocrc') }
            ];

            for (const badConfig of disallowedConfigs) {
                const res = await request(server.getHttpServer())
                    .post(`/api/session/${sessionId}/config`)
                    .send({ config: badConfig });
                expect(res.status, `Config ${JSON.stringify(badConfig)} should fail`).to.equal(400);
            }

            // Shell metacharacters / CLI flag injection values must be rejected
            const maliciousValues: Record<string, unknown>[] = [
                { theme: 'gitbook"; echo pwned #' },
                { theme: '--output=/tmp/pwned' },
                { language: '$(echo pwned)' },
                { name: '--config=/etc/passwd' },
                { base: '/../../etc' },
                { maxSearchResults: '15; touch /tmp/x' },
                { hideGenerator: 'true' },
                { toggleMenuItems: ['--output=/tmp/x'] },
                { navTabConfig: [{ id: 'invalid-tab', label: 'Bad' }] }
            ];

            for (const badValue of maliciousValues) {
                const res = await request(server.getHttpServer())
                    .post(`/api/session/${sessionId}/config`)
                    .send({ config: badValue });
                expect(res.status, `Value ${JSON.stringify(badValue)} should fail`).to.equal(400);
            }
        });

        it('should execute CompoDoc CLI without a shell using execFileSync and never run shell metacharacters', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;

            const fakeCliPath = path.join(testDir, 'fake-cli.js');
            const argvDumpPath = path.join(testDir, 'argv-dump.json');
            const injectionSentinel = path.join(outsideDir, 'shell-ran-sentinel.txt');

            await fs.writeFile(
                fakeCliPath,
                `const fs = require('fs');\nfs.writeFileSync(${JSON.stringify(argvDumpPath)}, JSON.stringify(process.argv.slice(2)));\n`
            );

            // Simulate defense-in-depth: even if session.config were tampered with in memory,
            // runCompoDocForSession must not invoke a shell and must drop disallowed/invalid flags.
            const session = (server as any).sessions.get(sessionId);
            session.config = {
                theme: 'material',
                language: 'en-US',
                hideGenerator: true,
                name: 'Safe Docs (v2)',
                // Tampered dangerous / shell-injection entries that must be dropped:
                output: outsideDir,
                includes: `"; touch "${injectionSentinel}" #`,
                extTheme: `$(touch "${injectionSentinel}")`,
                gaID: `UA-12345-1"; touch "${injectionSentinel}" #`
            };

            const prevNodeEnv = process.env.NODE_ENV;
            const prevCliPath = process.env.COMPODOC_CLI_PATH;
            try {
                process.env.NODE_ENV = 'production';
                process.env.COMPODOC_CLI_PATH = fakeCliPath;
                await (server as any).runCompoDocForSession(sessionId);
            } finally {
                process.env.NODE_ENV = prevNodeEnv;
                if (prevCliPath === undefined) {
                    delete process.env.COMPODOC_CLI_PATH;
                } else {
                    process.env.COMPODOC_CLI_PATH = prevCliPath;
                }
            }

            expect(await fs.pathExists(injectionSentinel)).to.be.false;
            expect(await fs.pathExists(argvDumpPath)).to.be.true;

            const capturedArgs: string[] = await fs.readJson(argvDumpPath);
            expect(capturedArgs).to.include('--theme');
            expect(capturedArgs).to.include('material');
            expect(capturedArgs).to.include('--hideGenerator');
            expect(capturedArgs).to.not.include('--output');
            expect(capturedArgs).to.not.include('--includes');
            expect(capturedArgs).to.not.include('--extTheme');
            expect(capturedArgs).to.not.include('--gaID');
            expect(capturedArgs).to.not.include(outsideDir);
        });
    });

    describe('2. Path Containment, Session ID Validation & Symlink Escape Prevention', () => {
        it('should reject malformed session IDs containing traversal or encoded separators', async () => {
            const badIds = ['..', '..%2f..', 'abc..def', 'abc%00def', 'bad$id'];
            for (const badId of badIds) {
                const res = await rawHttpRequest(boundPort, {
                    method: 'GET',
                    path: `/api/session/${badId}/templates`
                });
                expect(res.statusCode, `sessionId ${badId} should be rejected`).to.equal(400);
            }
        });

        it('should block path traversal and symlink escape in GET /api/templates/:templateName', async () => {
            // Legitimate request still works
            const okRes = await request(server.getHttpServer())
                .get('/api/templates/component')
                .expect(200);
            expect(okRes.body.content).to.include('dist component');

            // Path traversal attempt
            const relToOutside = path.relative(
                path.join(testDir, 'dist', 'templates', 'partials'),
                path.join(outsideDir, 'sentinel')
            );
            const travRes = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/templates/${encodeURIComponent(relToOutside)}`
            });
            expect(travRes.statusCode).to.equal(400);
            expect(travRes.body).to.not.include('OUTSIDE_HBS_SECRET');

            // Symlink escape inside partials dir
            const symlinkPath = path.join(testDir, 'dist', 'templates', 'partials', 'escape.hbs');
            await fs.symlink(path.join(outsideDir, 'sentinel.hbs'), symlinkPath);

            const symRes = await request(server.getHttpServer()).get('/api/templates/escape');
            expect(symRes.status).to.be.oneOf([400, 403]);
            expect(symRes.text).to.not.include('OUTSIDE_HBS_SECRET');
        });

        it('should block traversal, non-.hbs writes, and symlink escapes in session template endpoints', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;
            const session = (server as any).sessions.get(sessionId);

            // Legitimate read & write of nested partial still works
            await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/template/partials/component.hbs`)
                .send({ content: '<div>updated partial</div>' })
                .expect(200);

            const readBack = await request(server.getHttpServer())
                .get(`/api/session/${sessionId}/template/partials/component.hbs`)
                .expect(200);
            expect(readBack.body.content).to.equal('<div>updated partial</div>');

            // Traversal read
            const relToSecret = path.relative(
                session.templateDir,
                path.join(outsideDir, 'sentinel.hbs')
            );
            const travRead = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/session/${sessionId}/template/${encodeURIComponent(relToSecret)}`
            });
            expect(travRead.statusCode).to.equal(400);
            expect(travRead.body).to.not.include('OUTSIDE_HBS_SECRET');

            // Traversal write
            const writeTargetOutside = path.join(outsideDir, 'escaped-write.hbs');
            const relToWrite = path.relative(session.templateDir, writeTargetOutside);
            const travWrite = await rawHttpRequest(boundPort, {
                method: 'POST',
                path: `/api/session/${sessionId}/template/${encodeURIComponent(relToWrite)}`,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: 'SHOULD_NOT_WRITE' })
            });
            expect(travWrite.statusCode).to.equal(400);
            expect(await fs.pathExists(writeTargetOutside)).to.be.false;

            // Non-.hbs write must be rejected
            const nonHbsRes = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/template/partials/evil.js`)
                .send({ content: 'console.log(1)' });
            expect(nonHbsRes.status).to.equal(400);
            expect(await fs.pathExists(path.join(session.templateDir, 'partials', 'evil.js'))).to.be
                .false;

            // Null byte and backslash traversal attempts must be rejected
            const nullByteRes = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/session/${sessionId}/template/page.hbs%00.hbs`
            });
            expect(nullByteRes.statusCode).to.equal(400);

            const backslashRes = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/session/${sessionId}/template/..%5csentinel.hbs`
            });
            expect(backslashRes.statusCode).to.equal(400);

            // download-zip traversal must be rejected
            const zipTravRes = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/download-zip`)
                .send({
                    templatePath: '../../sentinel.hbs',
                    templateContent: '<div>test</div>'
                });
            expect(zipTravRes.status).to.equal(400);

            // Existing symlink read & write escape
            const existingSym = path.join(session.templateDir, 'partials', 'sym-escape.hbs');
            await fs.symlink(path.join(outsideDir, 'sentinel.hbs'), existingSym);

            const symRead = await request(server.getHttpServer()).get(
                `/api/session/${sessionId}/template/partials/sym-escape.hbs`
            );
            expect(symRead.status).to.equal(400);
            expect(symRead.text).to.not.include('OUTSIDE_HBS_SECRET');

            const symWrite = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/template/partials/sym-escape.hbs`)
                .send({ content: 'OVERWRITTEN' });
            expect(symWrite.status).to.equal(400);
            expect(await fs.readFile(path.join(outsideDir, 'sentinel.hbs'), 'utf8')).to.equal(
                'OUTSIDE_HBS_SECRET'
            );

            // Dangling symlink write escape
            const danglingTarget = path.join(outsideDir, 'dangling-created.hbs');
            const danglingSym = path.join(session.templateDir, 'partials', 'dangling.hbs');
            await fs.symlink(danglingTarget, danglingSym);

            const danglingWrite = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/template/partials/dangling.hbs`)
                .send({ content: 'DANGLING_WRITE' });
            expect(danglingWrite.status).to.equal(400);
            expect(await fs.pathExists(danglingTarget)).to.be.false;

            // Symlinked directory write escape
            const symDir = path.join(session.templateDir, 'linked-dir');
            await fs.symlink(outsideDir, symDir);
            const symDirWrite = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/template/linked-dir/new.hbs`)
                .send({ content: 'SYMLINK_DIR_WRITE' });
            expect(symDirWrite.status).to.equal(400);
            expect(await fs.pathExists(path.join(outsideDir, 'new.hbs'))).to.be.false;
        });

        it('should block traversal and non-.hbs writes in generateDocs and generateSessionDocs', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;
            const session = (server as any).sessions.get(sessionId);

            const escapeTarget = path.join(outsideDir, 'gen-escape.hbs');
            const relEscape = path.relative(session.templateDir, escapeTarget);

            // generateSessionDocs traversal
            const res1 = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/generate-docs`)
                .send({
                    customTemplateContent: 'ESCAPED',
                    templatePath: relEscape
                });
            expect(res1.status).to.equal(400);
            expect(await fs.pathExists(escapeTarget)).to.be.false;

            // generateSessionDocs non-.hbs
            const res2 = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/generate-docs`)
                .send({
                    customTemplateContent: 'ESCAPED',
                    templatePath: 'partials/evil.js'
                });
            expect(res2.status).to.equal(400);

            // generateDocs (/api/generate-docs) traversal
            const res3 = await request(server.getHttpServer()).post('/api/generate-docs').send({
                customTemplateContent: 'ESCAPED',
                templatePath: '../../../../../../tmp/should-not-write.hbs'
            });
            expect(res3.status).to.equal(400);

            // Legitimate generateSessionDocs with valid .hbs path succeeds
            const okRes = await request(server.getHttpServer())
                .post(`/api/session/${sessionId}/generate-docs`)
                .send({
                    customTemplateContent: '<div>valid template</div>',
                    templatePath: 'partials/component.hbs'
                })
                .expect(200);
            expect(okRes.body.success).to.be.true;
        });

        it('should block traversal and symlink escapes in serveSessionDocs and /docs/:sessionId/*', async () => {
            const sessionRes = await request(server.getHttpServer())
                .post('/api/session')
                .expect(200);
            const sessionId = sessionRes.body.sessionId;
            const session = (server as any).sessions.get(sessionId);

            // Create valid generated doc file
            await fs.writeFile(
                path.join(session.documentationDir, 'index.html'),
                '<html><body>Safe Docs</body></html>'
            );

            // Valid docs fetch works
            const okApiDoc = await request(server.getHttpServer())
                .get(`/api/session/${sessionId}/docs/index.html`)
                .expect(200);
            expect(okApiDoc.text).to.include('Safe Docs');

            const okDirectDoc = await request(server.getHttpServer())
                .get(`/docs/${sessionId}/index.html`)
                .expect(200);
            expect(okDirectDoc.text).to.include('Safe Docs');

            // Path traversal via /api/session/:id/docs/*
            const relSecret = path.relative(
                session.documentationDir,
                path.join(outsideDir, 'sentinel.txt')
            );
            const travApiDoc = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/session/${sessionId}/docs/${encodeURIComponent(relSecret)}`
            });
            expect(travApiDoc.statusCode).to.equal(400);
            expect(travApiDoc.body).to.not.include('OUTSIDE_SENTINEL_SECRET');

            // Path traversal via /docs/:id/*
            const travDirectDoc = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/docs/${sessionId}/${encodeURIComponent(relSecret)}`
            });
            expect(travDirectDoc.statusCode).to.equal(400);
            expect(travDirectDoc.body).to.not.include('OUTSIDE_SENTINEL_SECRET');

            // Raw unencoded path traversal via /api/session/:id/docs/*
            const rawTravApiDoc = await rawHttpRequest(boundPort, {
                method: 'GET',
                path: `/api/session/${sessionId}/docs/../../../etc/passwd`
            });
            expect(rawTravApiDoc.statusCode).to.equal(400);

            // Symlink escape inside documentationDir
            const docSym = path.join(session.documentationDir, 'leak.txt');
            await fs.symlink(path.join(outsideDir, 'sentinel.txt'), docSym);

            const symApiDoc = await request(server.getHttpServer()).get(
                `/api/session/${sessionId}/docs/leak.txt`
            );
            expect(symApiDoc.status).to.equal(400);
            expect(symApiDoc.text).to.not.include('OUTSIDE_SENTINEL_SECRET');

            const symDirectDoc = await request(server.getHttpServer()).get(
                `/docs/${sessionId}/leak.txt`
            );
            expect(symDirectDoc.status).to.equal(400);
            expect(symDirectDoc.text).to.not.include('OUTSIDE_SENTINEL_SECRET');
        });
    });

    describe('3. HTML Escaping & CSP in POST /api/render-page', () => {
        it('should HTML-escape all user-controlled fields, sanitize hrefs, and set strict CSP & nosniff headers', async () => {
            const payload = {
                templateContent: '<div>{{component.name}}</div>',
                templateData: {
                    component: {
                        name: '<script>window.__xssName=1</script>',
                        file: 'src/<img src=x onerror=alert(1)>.ts',
                        description: 'Line 1 <script>alert(1)</script>\nLine 2 <b>bold</b>',
                        implements: ['OnInit<svg onload=alert(1)>'],
                        selector: 'app-demo"><script>alert(2)</script>',
                        templateUrl: './demo.html" onload="alert(3)',
                        styleUrls: ['./demo.css<script>alert(4)</script>'],
                        methods: [
                            {
                                name: 'run" onclick="alert(5)',
                                description: '<img src=x onerror=alert(6)>',
                                type: 'void<script>alert(7)</script>'
                            }
                        ],
                        sourceCode: 'const x = "</script><script>alert(8)</script>";'
                    },
                    navTabs: [
                        {
                            id: 'info',
                            href: 'javascript:alert(9)',
                            label: 'Info<script>alert(10)</script>',
                            'data-link': 'info" onmouseover="alert(11)'
                        },
                        {
                            id: 'source',
                            href: '#source',
                            label: 'source',
                            'data-link': 'source'
                        }
                    ]
                }
            };

            const res = await request(server.getHttpServer())
                .post('/api/render-page')
                .send(payload)
                .expect(200);

            // Strict security headers
            expect(res.headers['x-content-type-options']).to.equal('nosniff');
            const csp = res.headers['content-security-policy'];
            expect(csp).to.be.a('string');
            expect(csp).to.include("object-src 'none'");
            expect(csp).to.include("frame-ancestors 'self'");
            expect(csp).to.match(/script-src[^;]*'self'/);
            expect(csp).to.not.match(/script-src[^;]*'unsafe-inline'/);
            const nonceMatch = csp.match(/'nonce-([^']+)'/);
            expect(nonceMatch, 'CSP should contain a script nonce').to.not.be.null;

            const html = res.text;
            expect(html).to.include(`<script nonce="${nonceMatch![1]}">`);

            // None of the raw XSS tags or dangerous attributes/URLs should appear unescaped
            expect(html).to.not.include('<script>window.__xssName=1</script>');
            expect(html).to.not.include('<img src=x onerror=alert(1)>');
            expect(html).to.not.include('<script>alert(1)</script>');
            expect(html).to.not.include('<svg onload=alert(1)>');
            expect(html).to.not.include('<script>alert(2)</script>');
            expect(html).to.not.include('<script>alert(4)</script>');
            expect(html).to.not.include('onclick="alert(5)"');
            expect(html).to.not.include('<img src=x onerror=alert(6)>');
            expect(html).to.not.include('<script>alert(7)</script>');
            expect(html).to.not.include('<script>alert(8)</script>');
            expect(html).to.not.include('href="javascript:alert(9)"');
            expect(html).to.not.include('<script>alert(10)</script>');
            expect(html).to.not.include('onmouseover="alert(11)"');

            // Escaped versions and legitimate structure should be present
            expect(html).to.include('&lt;script&gt;window.__xssName=1&lt;/script&gt;');
            expect(html).to.include(
                'Line 1 &lt;script&gt;alert(1)&lt;/script&gt;</p>\n<p>Line 2 &lt;b&gt;bold&lt;/b&gt;'
            );
            expect(html).to.include('href="#"');
            expect(html).to.include('href="#source"');
        });

        it('should render legitimate safe component preview HTML properly', async () => {
            const res = await request(server.getHttpServer())
                .post('/api/render-page')
                .send({
                    templateContent: '<div>{{component.name}}</div>',
                    templateData: {
                        component: {
                            name: 'UserProfileComponent',
                            file: 'src/app/user-profile.component.ts',
                            description: 'Displays a user profile.',
                            selector: 'app-user-profile',
                            templateUrl: './user-profile.component.html',
                            styleUrls: ['./user-profile.component.scss'],
                            methods: [
                                {
                                    name: 'loadUser',
                                    description: 'Loads user data',
                                    type: 'Promise<void>'
                                }
                            ],
                            sourceCode: 'export class UserProfileComponent {}'
                        },
                        navTabs: [
                            { id: 'info', href: '#info', label: 'info', 'data-link': 'info' },
                            {
                                id: 'source',
                                href: '#source',
                                label: 'source',
                                'data-link': 'source'
                            }
                        ]
                    }
                })
                .expect(200);

            expect(res.text).to.include('UserProfileComponent');
            expect(res.text).to.include('app-user-profile');
            expect(res.text).to.include('loadUser()');
            expect(res.text).to.include('Promise&lt;void&gt;');
            expect(res.text).to.include('export class UserProfileComponent {}');
        });
    });
});
