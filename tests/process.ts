import { execFile } from 'node:child_process';
import { describe, expect, it } from 'vitest';


// Node strips the types itself, it only needs the extension the sources leave out
let setup = `
        import { registerHooks } from 'node:module';

        registerHooks({ resolve: (path, context, next) => next(/^\\.\\/\\w+$/.test(path) ? path + '.ts' : path, context) });

        let n = 0,
            { default: queue } = await import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)});

        process.on('exit', () => console.log('ran ' + n));
    `;


function run(code: string) {
    return new Promise<string>((resolve) => {
        execFile(
            process.execPath,
            ['--no-warnings', '--input-type=module', '-e', setup + code],
            { timeout: 4000 },
            (error, stdout, stderr) => resolve(error ? `${error.killed ? 'still alive' : 'failed'} ${stderr}` : stdout.trim())
        );
    });
}


describe.concurrent('process', () => {

    it.each([
        ['immediate, never used', 'queue.immediate();', 0],
        ['immediate', 'let s = queue.immediate(); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['immediate, throttled', 'let s = queue.immediate().throttle(1, 60); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['immediate, throttled, timer only', 'let s = queue.immediate().throttle(1, 500); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['immediate, short throttle', 'let s = queue.immediate().throttle(2, 5); for (let i = 0; i < 9; i++) s.add(() => { n++; });', 9],
        ['immediate, task added by a task', 'let s = queue.immediate(); s.add(() => { n++; s.add(() => { n++; }); });', 2],
        ['immediate, used again after idling', 'let s = queue.immediate(), add = () => s.add(() => { n++; }); add(); setTimeout(() => { add(); add(); }, 50);', 3],
        ['immediate, throwing tasks', `
            let s = queue.immediate();

            process.on('uncaughtException', () => { n += 10; });
            s.add(() => { throw new Error(); });
            s.add(() => { n++; });
            s.add(() => { throw new Error(); });
        `, 21],
        ['micro, throttled', 'let s = queue.micro().throttle(1, 60); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['micro, throttled, timer only', 'let s = queue.micro().throttle(1, 500); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['micro, short throttle', 'let s = queue.micro().throttle(1, 5); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3],
        ['micro, short throttle without setImmediate', `
            globalThis.setImmediate = undefined;

            let s = queue.micro().throttle(1, 5);

            for (let i = 0; i < 3; i++) s.add(() => { n++; });
        `, 3],
        ['raf, throttled', 'let s = queue.raf().throttle(1, 60); for (let i = 0; i < 3; i++) s.add(() => { n++; });', 3]
    ])('runs every task, then exits (%s)', async (_, code, n) => {
        expect(await run(code)).toBe(`ran ${n}`);
    });

});
