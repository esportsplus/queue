import { runInNewContext } from 'node:vm';
import { setFlagsFromString } from 'node:v8';
import { describe, expect, it } from 'vitest';

import { POOL_SLOTS, PREALLOCATE } from '../src/constants';
import { Queue } from '../src/queue';


setFlagsFromString('--expose-gc');


let gc = runInNewContext('gc') as () => void;


function pooled(q: Queue<unknown>) {
    let n = 0,
        node = (q as any).pool;

    while (node !== null) {
        n++;
        node = node.next;
    }

    return n;
}

async function survivors(preallocate: number, n: number, drain: number) {
    let q = new Queue<object>(preallocate),
        refs: WeakRef<object>[] = [];

    (() => {
        for (let i = 0; i < n; i++) {
            let value = { i };

            q.add(value);
            refs.push(new WeakRef(value));
        }

        for (let i = 0; i < drain; i++) {
            q.next();
        }
    })();

    q.clear();

    // WeakRef targets stay alive until the current job ends
    await new Promise(resolve => setTimeout(resolve, 0));
    gc();

    expect(q.length).toBe(0);

    return refs.filter(ref => ref.deref() !== undefined).length;
}


describe('Queue retention', () => {

    describe('clear()', () => {

        it.each([
            [0, 10, 0],
            [0, 10, 4],
            [1, 3, 0],
            [4, 3, 0],
            [4, 3, 2],
            [4, 4, 0],
            [4, 11, 0],
            [4, 11, 6],
            [128, 1000, 0],
            [1000000, 10, 0]
        ])('releases every value (preallocate %i, %i added, %i drained)', async (preallocate, n, drain) => {
            expect(await survivors(preallocate, n, drain)).toBe(0);
        });

        it.each([0, 1, 2, 3, 128])('queue is reusable after every fill level (preallocate %i)', (preallocate) => {
            let q = new Queue<number>(preallocate);

            for (let n = 0; n < 10; n++) {
                for (let drain = 0; drain <= n; drain++) {
                    for (let i = 0; i < n; i++) {
                        q.add(-1);
                    }

                    for (let i = 0; i < drain; i++) {
                        q.next();
                    }

                    q.clear();

                    expect(q.length).toBe(0);
                    expect(q.next()).toBeUndefined();

                    for (let i = 0; i < 7; i++) {
                        q.add(i);
                    }

                    for (let i = 0; i < 7; i++) {
                        expect(q.next()).toBe(i);
                    }

                    expect(q.next()).toBeUndefined();
                }
            }
        });

    });


    describe('pool', () => {

        it('is capped after a burst', () => {
            let n = POOL_SLOTS * 2,
                q = new Queue<number>(128);

            for (let i = 0; i < n; i++) {
                q.add(i);
            }

            for (let i = 0; i < n; i++) {
                if (q.next() !== i) {
                    throw new Error(`out of order at ${i}`);
                }
            }

            expect(pooled(q)).toBe(POOL_SLOTS / 128);
        });

        it('keeps one node when a node is larger than the cap', () => {
            let preallocate = POOL_SLOTS + 1,
                q = new Queue<number>(preallocate);

            for (let i = 0; i < preallocate * 2; i++) {
                q.add(i);
            }

            for (let i = 0; i < preallocate * 2; i++) {
                q.next();
            }

            expect(pooled(q)).toBe(1);
        });

        it('count stays correct while nodes cycle', () => {
            let q = new Queue<number>(2);

            for (let i = 0; i < 100; i++) {
                for (let j = 0; j < 9; j++) {
                    q.add(j);
                }

                for (let j = 0; j < 9; j++) {
                    q.next();
                }

                expect((q as any).pooled).toBe(pooled(q));
            }
        });

    });


    describe('values', () => {

        it('falsy values and undefined are stored and counted', () => {
            let q = new Queue<unknown>(2),
                values = [undefined, null, 0, '', false, NaN];

            for (let value of values) {
                q.add(value);
            }

            expect(q.length).toBe(values.length);

            for (let value of values) {
                expect(q.next()).toBe(value);
            }

            expect(q.length).toBe(0);
        });

        it.each([1.5, NaN, Infinity, 2 ** 32])('invalid preallocate %d throws at construction', (preallocate) => {
            expect(() => new Queue<number>(preallocate)).toThrow(
                `@esportsplus/queue: preallocate must be an integer below 2^32, received ${preallocate}`
            );
        });

        it.each([0, -1, 0.5, -Infinity])('preallocate %d uses the default', (preallocate) => {
            let q = new Queue<number>(preallocate);

            q.add(-1);

            // One item always queued, a node without a size would grow by a slot for each of these
            for (let i = 0; i < PREALLOCATE * 10; i++) {
                q.add(i);
                q.next();
            }

            let node = (q as any).head,
                slots = pooled(q) * PREALLOCATE;

            while (node !== null) {
                expect(node.data.length).toBe(PREALLOCATE);
                slots += PREALLOCATE;
                node = node.next;
            }

            expect(slots).toBeLessThanOrEqual(PREALLOCATE * 2);
        });

        it('largest array length is accepted', () => {
            let q = new Queue<number>(2 ** 32 - 1);

            q.add(1);

            expect(q.next()).toBe(1);
        });

    });

});
