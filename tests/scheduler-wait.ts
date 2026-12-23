import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_DELAY, TIMER_ONLY, TIMER_SLACK } from '../src/constants';
import { Queue } from '../src/queue';
import { Scheduler } from '../src/scheduler';
import type { Task } from '../src/types';
import api from '../src/index';


// Longest interval that is still waited out to the millisecond
const PRECISE = TIMER_ONLY - 1;


let calls: number,
    executed: number[],
    pending: (() => void) | null,
    scheduler: Scheduler;


function add(...ids: number[]) {
    for (let id of ids) {
        scheduler.add(() => executed.push(id));
    }
}

function flush() {
    let task = pending!;

    pending = null;
    task();
}


describe('Scheduler throttle wait', () => {

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(100000);

        calls = 0;
        executed = [];
        pending = null;
        scheduler = new Scheduler(new Queue<Task>(4), (task) => {
            calls++;
            pending = task;
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });


    it('waits on one timer, then returns through the scheduler for the tail', () => {
        scheduler.throttle(1, PRECISE);
        add(1, 2);
        flush();
        flush();

        expect(calls).toBe(2);
        expect(pending).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(PRECISE - TIMER_SLACK - 1);

        expect(pending).toBeNull();

        vi.advanceTimersByTime(1);

        expect(calls).toBe(3);

        // Tail: every early flush goes straight back to the scheduler
        for (let i = 0; i < TIMER_SLACK; i++) {
            flush();

            expect(executed).toEqual([1]);
            expect(pending).not.toBeNull();
            expect(vi.getTimerCount()).toBe(0);

            vi.advanceTimersByTime(1);
        }

        flush();

        expect(executed).toEqual([1, 2]);
        expect(calls).toBe(3 + TIMER_SLACK);
        expect(pending).toBeNull();
    });

    it.each([[1, 1], [1, TIMER_SLACK], [10, TIMER_SLACK], [1000, 1]])('throttle(%d, %d) never creates a timer', (limit, ms) => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(limit, ms);

        for (let i = 0; i < limit * 3; i++) {
            add(i);
        }

        for (let i = 0; i < ms * 2; i++) {
            flush();
            vi.advanceTimersByTime(1);
        }

        flush();

        expect(executed.length).toBe(limit * 3);
        expect(calls).toBe(ms * 2 + 1);
        expect(spy).not.toHaveBeenCalled();
    });

    it.each([TIMER_ONLY, 1000, 60000])('waits on one timer without a single recheck (%dms)', (ms) => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(1, ms);
        add(1, 2);
        flush();
        flush();

        vi.advanceTimersByTime(ms - 1);

        expect(calls).toBe(2);
        expect(pending).toBeNull();

        vi.advanceTimersByTime(1);

        expect(calls).toBe(3);

        flush();

        expect(executed).toEqual([1, 2]);
        expect(calls).toBe(3);
        expect(spy.mock.calls.map(args => args[1])).toEqual([ms]);
    });

    it.each([[499, 499 - TIMER_SLACK, TIMER_SLACK], [500, 500, 0]])('a %dms interval sets a %dms timer and rechecks %d times', (ms, delay, rechecks) => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(1, ms);
        add(1, 2);

        while (executed.length < 2) {
            if (pending) {
                flush();
            }

            if (pending === null || calls > 2) {
                vi.advanceTimersByTime(1);
            }
        }

        expect(spy.mock.calls.map(args => args[1])).toEqual([delay]);
        expect(calls).toBe(3 + rechecks);
    });

    it('a timer that fires 1ms early only rechecks for that 1ms', () => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(1, 1000);
        add(1, 2, 3);
        flush();
        flush();

        vi.setSystemTime(99999);
        vi.advanceTimersByTime(1000);

        expect(Date.now()).toBe(100999);

        for (let i = 0; i < 5; i++) {
            flush();

            expect(executed).toEqual([1]);
            expect(pending).not.toBeNull();
            expect(vi.getTimerCount()).toBe(0);
        }

        vi.setSystemTime(101000);
        flush();

        expect(executed).toEqual([1, 2]);

        // The next wait starts with a timer again
        flush();

        expect(pending).toBeNull();
        expect(spy.mock.calls.map(args => args[1])).toEqual([1000, 1000]);
    });

    it('starts 1ms apart wait on timers, not on rechecks', () => {
        scheduler.throttle(20, 500);

        for (let i = 0; i < 20; i++) {
            add(i);
            flush();
            vi.advanceTimersByTime(1);
        }

        for (let i = 20; i < 60; i++) {
            add(i);
        }

        calls = 0;

        // Per task one flush and one check that sets the timer
        for (let i = 0; i < 2000; i++) {
            while (pending && calls <= 80) {
                flush();
            }

            vi.advanceTimersByTime(1);
        }

        expect(calls).toBeLessThanOrEqual(80);
        expect(executed.length).toBe(60);
    });

    it('a late timer runs every task with a free slot in one flush', () => {
        scheduler.throttle(5, 1000);

        for (let i = 0; i < 5; i++) {
            add(i);
            flush();
            vi.advanceTimersByTime(5);
        }

        add(5, 6, 7, 8, 9);
        flush();

        // Timer fires at 1012, slots became free at 1000, 1005 and 1010
        vi.setSystemTime(100037);
        vi.advanceTimersByTime(975);
        flush();

        expect(Date.now()).toBe(101012);
        expect(executed).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });

    it('leaves room for a slow scheduler', () => {
        let frame = 30,
            spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(1, PRECISE);
        add(1, 2);
        flush();

        // Scheduler takes a frame to come back
        vi.advanceTimersByTime(frame);
        flush();

        expect(spy.mock.calls.map(args => args[1])).toEqual([PRECISE - frame - frame - TIMER_SLACK]);

        vi.advanceTimersByTime(PRECISE - frame - frame - TIMER_SLACK);

        expect(pending).not.toBeNull();
    });

    it('never waits when the interval is within the slack of a slow scheduler', () => {
        let frame = 30;

        scheduler.throttle(1, frame * 2 + TIMER_SLACK);
        add(1, 2);
        flush();

        for (let i = 0; i < 2; i++) {
            vi.advanceTimersByTime(frame);
            flush();

            expect(executed).toEqual([1]);
            expect(vi.getTimerCount()).toBe(0);
        }

        vi.advanceTimersByTime(frame);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it('waits after an idle period', () => {
        scheduler.throttle(1, PRECISE);
        add(1);
        flush();

        vi.advanceTimersByTime(300);
        add(2);
        flush();

        // Idle time is not scheduler time, the next check corrects it
        expect(vi.getTimerCount()).toBe(0);

        flush();

        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(PRECISE - 300 - TIMER_SLACK);

        expect(pending).not.toBeNull();

        vi.advanceTimersByTime(TIMER_SLACK);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it('a timer one full tick late still flushes on time', () => {
        scheduler.throttle(1, PRECISE);
        add(1, 2);
        flush();
        flush();

        // Clock runs ahead of the timer by the tick
        vi.setSystemTime(100000 + TIMER_SLACK);
        vi.advanceTimersByTime(PRECISE - TIMER_SLACK);
        flush();

        expect(Date.now()).toBe(100000 + PRECISE);
        expect(executed).toEqual([1, 2]);
    });

    it('add() and schedule() during the wait keep order, limit and the single timer', () => {
        scheduler.throttle(2, PRECISE);
        add(1, 2, 3);
        flush();
        flush();
        add(4, 5);
        scheduler.schedule();

        expect(pending).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(PRECISE - TIMER_SLACK);

        expect(pending).not.toBeNull();

        vi.advanceTimersByTime(TIMER_SLACK);
        flush();

        expect(executed).toEqual([1, 2, 3, 4]);
        expect(scheduler.length).toBe(1);
    });

    it('waits again when the timer fires early', () => {
        scheduler.throttle(1, PRECISE);
        add(1, 2);
        flush();
        flush();

        vi.advanceTimersByTime(PRECISE - TIMER_SLACK);
        vi.setSystemTime(100000 + PRECISE - TIMER_SLACK - 1);

        // First check measures the scheduler again, second one waits
        flush();
        flush();

        expect(executed).toEqual([1]);
        expect(pending).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(1);

        expect(pending).not.toBeNull();

        vi.advanceTimersByTime(TIMER_SLACK);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it('rounds a fractional wait up', () => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(3, 100 / 3);
        add(1, 2, 3, 4);
        flush();
        flush();

        expect(spy.mock.calls.map(args => args[1])).toEqual([Math.ceil(100 / 3 - TIMER_SLACK)]);

        vi.advanceTimersByTime(33);
        flush();

        expect(executed).toEqual([1, 2, 3]);

        vi.advanceTimersByTime(1);
        flush();

        expect(executed).toEqual([1, 2, 3, 4]);
    });

    it('throttle() during the wait applies the new interval', () => {
        scheduler.throttle(1, 60000);
        add(1, 2, 3);
        flush();
        flush();

        vi.advanceTimersByTime(100);
        scheduler.throttle(1, 50);
        flush();

        expect(executed).toEqual([1, 2]);

        flush();
        scheduler.throttle(1, PRECISE);
        flush();

        vi.advanceTimersByTime(PRECISE - TIMER_SLACK - 1);

        expect(pending).toBeNull();
        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(TIMER_SLACK);
        flush();

        expect(executed).toEqual([1, 2]);

        vi.advanceTimersByTime(1);
        flush();

        expect(executed).toEqual([1, 2, 3]);
    });

    it.each([[1, MAX_DELAY * 2], [1, Number.MAX_VALUE]])('throttle(%d, %d) parks on the longest timer until reconfigured', (limit, ms) => {
        let spy = vi.spyOn(globalThis, 'setTimeout');

        scheduler.throttle(1, 1);
        add(1, 2);
        flush();
        scheduler.throttle(limit, ms);
        flush();

        expect(executed).toEqual([1]);
        expect(spy.mock.calls.map(args => args[1])).toEqual([MAX_DELAY]);

        scheduler.throttle(1, 0);
        flush();

        expect(executed).toEqual([1, 2]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('clock moving backwards never waits longer than one interval at a time', () => {
        scheduler.throttle(1, 1000);
        add(1, 2);
        flush();

        vi.setSystemTime(100000 - 3600000);
        flush();

        // Clock is corrected while waiting
        vi.setSystemTime(100500);
        vi.advanceTimersByTime(1000);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it('run() during the wait replaces the timer', () => {
        let run: () => void;

        scheduler.throttle(1, 1000);
        add(1, 2);
        run = pending!;
        flush();
        flush();
        run();

        expect(vi.getTimerCount()).toBe(1);

        vi.setSystemTime(101000);
        run();

        expect(executed).toEqual([1, 2]);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('stays usable when the scheduler throws after the wait', () => {
        let fail = false,
            s = new Scheduler(new Queue<Task>(4), (task) => {
                if (fail) {
                    throw new Error('scheduler broke');
                }

                pending = task;
            });

        s.throttle(1, 1000);
        s.add(() => executed.push(1));
        s.add(() => executed.push(2));
        flush();
        flush();
        fail = true;

        expect(() => vi.advanceTimersByTime(1000)).toThrow('scheduler broke');

        fail = false;
        s.add(() => executed.push(3));
        flush();

        expect(executed).toEqual([1, 2]);
        expect(s.length).toBe(1);
    });

    it('a throwing task uses one slot', () => {
        scheduler.throttle(2, 3000);
        scheduler.add(() => { throw new Error('boom'); });
        add(1, 2);

        expect(() => flush()).toThrow('boom');
        expect(vi.getTimerCount()).toBe(0);

        flush();

        expect(executed).toEqual([1]);

        flush();

        expect(vi.getTimerCount()).toBe(1);

        vi.advanceTimersByTime(3000);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it('reschedules through the scheduler when setTimeout is unavailable', () => {
        scheduler.throttle(1, 1000);
        add(1, 2);
        flush();

        vi.stubGlobal('setTimeout', undefined);
        flush();
        flush();

        expect(calls).toBe(4);
        expect(executed).toEqual([1]);

        vi.setSystemTime(101000);
        flush();

        expect(executed).toEqual([1, 2]);
    });

    it.each([TIMER_ONLY, 1000])('api.raf() starts on the first frame after the wait although timers are late (%dms)', (ms) => {
        let base = Date.now(),
            frames = 0,
            setTimeout = globalThis.setTimeout,
            starts: number[] = [];

        // Frames every 16ms, every other timer fires 15ms late
        vi.stubGlobal('requestAnimationFrame', (task: () => void) => {
            frames++;
            return setTimeout(task, 16 - (Date.now() - base) % 16);
        });
        vi.stubGlobal('setTimeout', (task: () => void, delay: number) => setTimeout(task, delay + 15));

        let s = api.raf().throttle(1, ms);

        s.add(() => starts.push(Date.now() - base));
        s.add(() => starts.push(Date.now() - base));
        vi.advanceTimersByTime(ms * 2);

        expect(starts).toEqual([16, Math.ceil((16 + ms) / 16) * 16]);
        expect(frames).toBeLessThan(8);
    });

    it('api.micro() leaves the event loop free until the tail', async () => {
        vi.useRealTimers();

        let order: string[] = [];

        await new Promise<void>((resolve) => {
            api.micro()
                .throttle(1, 100)
                .add(() => order.push('first'))
                .add(() => {
                    order.push('second');
                    resolve();
                });
            setTimeout(() => order.push('timer'), 1);
        });

        expect(order).toEqual(['first', 'timer', 'second']);
    });

});
