import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Queue } from '../src/queue';
import { Scheduler } from '../src/scheduler';
import type { Task } from '../src/types';
import api from '../src/index';


let executed: number[],
    pending: (() => void) | null,
    scheduler: Scheduler;


function add(...ids: number[]) {
    for (let id of ids) {
        scheduler.add(() => executed.push(id));
    }
}

function counted() {
    let n = 0,
        start = (scheduler as any).oldest;

    while (start !== null) {
        n++;
        start = start.next;
    }

    return n;
}

function flush() {
    let task = pending!;

    pending = null;
    task();
}

function turn() {
    if (pending) {
        flush();
    }

    vi.advanceTimersByTime(1);
}


describe('Scheduler throttle', () => {

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(100000);

        executed = [];
        pending = null;
        scheduler = new Scheduler(new Queue<Task>(4), (task) => { pending = task; });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });


    describe('window', () => {

        it.each([[1, 50], [5, 1000], [20, 100]])('throttle(%d, %d) runs at most limit tasks per ms', (limit, ms) => {
            let runs: number[] = [];

            scheduler.throttle(limit, ms);

            for (let i = 0; i < limit * 4; i++) {
                scheduler.add(() => runs.push(Date.now()));
            }

            for (let i = 0; i <= ms * 3; i++) {
                if (pending) {
                    flush();
                }

                vi.advanceTimersByTime(1);
            }

            expect(runs).toEqual(Array.from({ length: limit * 4 }, (_, i) => 100000 + Math.floor(i / limit) * ms));
        });

        it('starts with the flush, not with the end of its tasks', () => {
            scheduler.throttle(1, 400);
            scheduler.add(() => { vi.setSystemTime(100300); });
            add(1);
            flush();

            vi.setSystemTime(100399);
            flush();

            expect(executed).toEqual([]);

            vi.setSystemTime(100400);
            flush();

            expect(executed).toEqual([1]);
        });

    });


    describe('sliding window', () => {

        it('free slots are used at once', () => {
            scheduler.throttle(5, 1000);
            vi.advanceTimersByTime(19);
            add(1);
            flush();
            vi.advanceTimersByTime(31);
            add(2);
            flush();

            expect(executed).toEqual([1, 2]);

            // 3 slots left, the one of task 1 is free again after 1000ms
            add(3, 4, 5, 6, 7);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5]);

            vi.setSystemTime(101018);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5]);

            vi.setSystemTime(101019);
            scheduler.throttle(5, 1000);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5, 6]);
        });

        it('no span has more starts than the limit, no task waits while a slot is free', () => {
            let seed = 1;

            // Park-Miller, keeps a failure reproducible
            function random(n: number) {
                seed = seed * 48271 % 2147483647;

                return seed % n;
            }

            for (let round = 0; round < 200; round++) {
                let limit = 1 + random(8),
                    ms = random(4) ? 1 + random(120) : 490 + random(40),
                    slow = random(3) === 0,
                    tasks: { added: number; ended: number; started: number }[] = [],
                    total = 1 + random(60);

                pending = null;
                scheduler = new Scheduler(new Queue<Task>(4), (task) => { pending = task; });
                scheduler.throttle(limit, ms);

                for (let n = 0; n < total || scheduler.length; turn()) {
                    for (let i = random(4) ? 0 : random(limit * 2); i > 0 && n < total; i--, n++) {
                        let task = { added: Date.now(), ended: 0, started: 0 };

                        scheduler.add(() => {
                            task.started = Date.now();
                            tasks.push(task);

                            if (slow && random(4) === 0) {
                                vi.setSystemTime(task.started + random(ms * 2));
                            }

                            task.ended = Date.now();
                        });
                    }
                }

                expect(tasks.length).toBe(total);

                for (let i = 0; i < total; i++) {
                    let { added, started } = tasks[i],
                        free = i < limit ? 0 : tasks[i - limit].started + ms,
                        ready = Math.max(added, free, i ? tasks[i - 1].ended : 0);

                    if (started < free || started > ready + 1) {
                        throw new Error(`round ${round}: throttle(${limit}, ${ms}) task ${i} ready at ${ready}, started at ${started}, slot free at ${free}`);
                    }
                }
            }
        });

        it('tasks started late in a slow flush count from their own start', () => {
            scheduler.throttle(3, 1000);
            scheduler.add(() => { vi.setSystemTime(100900); });
            add(1, 2, 3, 4, 5);
            flush();

            expect(executed).toEqual([1, 2]);

            vi.setSystemTime(101000);
            flush();

            expect(executed).toEqual([1, 2, 3]);

            vi.setSystemTime(101899);
            flush();

            expect(executed).toEqual([1, 2, 3]);

            vi.setSystemTime(101900);
            scheduler.throttle(3, 1000);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5]);
        });

        it('memory is bounded by the starts within the window and by the limit', () => {
            scheduler.throttle(1000000, 100);

            for (let i = 0; i < 2000; i++) {
                add(i);
                turn();

                expect(counted()).toBeLessThanOrEqual(100);
            }

            expect(executed.length).toBe(2000);

            scheduler.throttle(5, 1000);

            for (let i = 0; i < 20000; i++) {
                if (i % 10 === 0) {
                    add(i);
                }

                turn();

                if (i > 1000) {
                    expect(counted()).toBeLessThanOrEqual(5);
                }
            }
        });

        it('a full burst costs one entry', () => {
            scheduler.throttle(1000, 1000);

            for (let i = 0; i < 1500; i++) {
                add(i);
            }

            flush();

            expect(executed.length).toBe(1000);
            expect(counted()).toBe(1);
        });

    });


    describe('throttle() called again', () => {

        it('keeps counting the starts within the window', () => {
            scheduler.throttle(2, 1000);
            add(1, 2, 3, 4, 5, 6, 7);
            flush();

            for (let i = 0; i < 10; i++) {
                scheduler.throttle(2, 1000);
                turn();
            }

            expect(executed).toEqual([1, 2]);

            // 5 slots, 2 of them are taken
            scheduler.throttle(5, 1000);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5]);
        });

        it('a lower limit waits until enough starts have left', () => {
            scheduler.throttle(3, 1000);

            for (let i = 1; i < 4; i++) {
                add(i);
                flush();
                vi.advanceTimersByTime(100);
            }

            scheduler.throttle(1, 1000);
            add(4);

            while (executed.length < 4) {
                turn();
            }

            // Task 3 started at 200, turn() moves on after the flush
            expect(Date.now()).toBe(101201);
        });

        it.each([[Infinity, 1000], [1, 0]])('tasks started during throttle(%d, %d) are not counted', (limit, ms) => {
            let spy = vi.spyOn(Date, 'now');

            scheduler.throttle(limit, ms);
            add(1);
            flush();

            expect(spy).not.toHaveBeenCalled();

            scheduler.throttle(1, 1000);
            add(2, 3);
            flush();
            flush();

            expect(executed).toEqual([1, 2]);
        });

    });


    describe('clock moving backwards', () => {

        it.each([1, 500, 3600000])('by %dms stalls for one interval at most and leaves nothing behind', (jump) => {
            scheduler.throttle(3, 1000);

            for (let i = 0; i < 3; i++) {
                add(i);
                flush();
                vi.advanceTimersByTime(10);
            }

            vi.setSystemTime(100020 - jump);
            add(3, 4, 5, 6);

            for (let i = 0; i < 1000; i++) {
                turn();
            }

            // No double burst either
            expect(executed).toEqual([0, 1, 2]);

            turn();

            expect(executed).toEqual([0, 1, 2, 3, 4, 5]);
            expect(counted()).toBe(1);

            for (let i = 0; i < 1000; i++) {
                turn();
            }

            expect(executed).toEqual([0, 1, 2, 3, 4, 5, 6]);
            expect(counted()).toBe(1);
        });

    });


    describe('throwing task', () => {

        it('uses one slot and keeps the order and every remaining task', () => {
            let runs: [number, number][] = [];

            scheduler.throttle(2, 100);

            for (let i = 0; i < 6; i++) {
                scheduler.add(() => {
                    runs.push([i, Date.now() - 100000]);

                    if (i % 2 === 0) {
                        throw new Error(`boom ${i}`);
                    }
                });
            }

            let errors: string[] = [];

            for (let i = 0; i < 1000; i++) {
                if (pending) {
                    try {
                        flush();
                    }
                    catch (e) {
                        errors.push((e as Error).message);
                    }
                }

                vi.advanceTimersByTime(1);
            }

            expect(errors).toEqual(['boom 0', 'boom 2', 'boom 4']);
            // The loop takes 1ms per flush
            expect(runs).toEqual([[0, 0], [1, 1], [2, 100], [3, 101], [4, 200], [5, 201]]);
            expect(scheduler.length).toBe(0);
        });

    });


    describe('clock', () => {

        it('is not read while not throttled', () => {
            let spy = vi.spyOn(Date, 'now');

            add(1, 2);
            flush();

            expect(executed).toEqual([1, 2]);
            expect(spy).not.toHaveBeenCalled();
        });

        it('first window starts right after throttle() is called', () => {
            add(1);
            flush();
            scheduler.throttle(1, 1000);
            add(2, 3);
            flush();

            expect(executed).toEqual([1, 2]);

            flush();

            expect(executed).toEqual([1, 2]);
        });

    });


    describe('arguments', () => {

        it.each([0, -1, 0.5, 1.5, NaN, -Infinity])('limit %d throws', (limit) => {
            expect(() => scheduler.throttle(limit, 1000)).toThrow(
                `@esportsplus/queue: throttle limit must be an integer of 1 or more, received ${limit}`
            );
        });

        it.each([-1, NaN, Infinity, -Infinity])('ms %d throws', (ms) => {
            expect(() => scheduler.throttle(1, ms)).toThrow(
                `@esportsplus/queue: throttle ms must be a finite number of 0 or more, received ${ms}`
            );
            expect(() => scheduler.throttle(Infinity, ms)).toThrow('throttle ms');
        });

        it('a rejected call keeps the current throttle and wait', () => {
            scheduler.throttle(1, 1000);
            add(1, 2);
            flush();
            flush();

            expect(() => scheduler.throttle(-1, 10)).toThrow();
            expect(() => scheduler.throttle(5, NaN)).toThrow();
            expect(pending).toBeNull();
            expect(vi.getTimerCount()).toBe(1);

            vi.advanceTimersByTime(1000);
            flush();

            expect(executed).toEqual([1, 2]);
        });

        it.each([[Infinity, 1000], [Infinity, 0], [3, 0]])('throttle(%d, %d) turns the interval off, also during a wait', (limit, ms) => {
            scheduler.throttle(1, 60000);
            add(1, 2, 3, 4);
            flush();
            flush();

            expect(executed).toEqual([1]);

            scheduler.throttle(limit, ms);

            expect(vi.getTimerCount()).toBe(0);

            flush();
            add(5);
            flush();

            expect(executed).toEqual([1, 2, 3, 4, 5]);
        });

    });


    describe('falsy tasks', () => {

        it('are skipped without ending the batch', () => {
            add(1);
            scheduler.add(undefined as unknown as Task);
            scheduler.add(null as unknown as Task);
            add(2);
            flush();

            expect(executed).toEqual([1, 2]);
            expect(pending).toBeNull();
        });

        it('do not use up the limit', () => {
            scheduler.throttle(2, 1000);
            scheduler.add(undefined as unknown as Task);
            add(1);
            scheduler.add(undefined as unknown as Task);
            add(2, 3);
            flush();

            expect(executed).toEqual([1, 2]);
            expect(scheduler.length).toBe(1);
        });

        it('do not pull tasks added during a flush into it', () => {
            scheduler.add(undefined as unknown as Task);
            scheduler.add(() => add(1));
            flush();

            expect(executed).toEqual([]);

            flush();

            expect(executed).toEqual([1]);
        });

    });


    describe('api.micro() event loop', () => {

        // Several windows, the first message of a port can take longer than one
        function order(ms: number) {
            let order: string[] = [];

            return new Promise<string[]>((resolve) => {
                let micro = api.micro().throttle(1, ms);

                for (let i = 0; i < 5; i++) {
                    micro.add(() => order.push('task'));
                }

                micro.add(() => resolve(order));
                setTimeout(() => order.push('timer'), 1);
            });
        }

        beforeEach(() => {
            vi.useRealTimers();
        });

        it.each([10, 16])('stays free during a %dms interval', async (ms) => {
            expect(await order(ms)).toContain('timer');
        });

        it('stays free without setImmediate', async () => {
            vi.stubGlobal('setImmediate', undefined);

            expect(await order(10)).toContain('timer');
        });

        it('still flushes without setImmediate and MessageChannel', async () => {
            vi.stubGlobal('MessageChannel', undefined);
            vi.stubGlobal('setImmediate', undefined);

            expect((await order(10)).filter(entry => entry === 'task').length).toBe(5);
        });

    });

});
