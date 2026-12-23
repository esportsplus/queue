import { MAX_DELAY, READY, RUNNING, SCHEDULED, TIMER_ONLY, TIMER_SLACK } from './constants';
import { Queue } from './queue';
import type { Start, Task } from './types';


class Scheduler {
    private lastCheckAt = 0;
    private newest: Start | null = null;
    private oldest: Start | null = null;
    private queue: Queue<Task>;
    private resume: () => void;
    private scheduler: (task: () => void) => void;
    private started = 0;
    private state = READY;
    private task: () => void;
    private throttled: { interval: number; limit: number } | null = null;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private timerOnly: number;
    private waited = false;
    private yielder: Scheduler['scheduler'] | null;


    // A scheduler that would block the event loop while it waits needs a yielder, it runs between two checks. One that
    // sleeps between two flushes rechecks for next to nothing, it can raise timerOnly to stay precise
    constructor(queue: Queue<Task>, scheduler: Scheduler['scheduler'], yielder: Scheduler['yielder'] = null, timerOnly = TIMER_ONLY) {
        this.queue = queue;
        this.resume = () => {
            this.timer = null;
            this.state = READY;
            this.schedule();
        };
        this.scheduler = scheduler;
        this.task = () => this.run();
        this.timerOnly = timerOnly;
        this.yielder = yielder;
    }


    private cancel() {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
    }

    private expire(now: number, interval: number) {
        let newest = this.newest,
            oldest = this.oldest;

        // Clock moved backwards, every start counts from now or it would not expire until the clock caught up
        if (newest !== null && newest.at > now) {
            newest.at = now;
            newest.count = this.started;
            oldest = newest;
        }

        while (oldest !== null && interval <= now - oldest.at) {
            this.started -= oldest.count;
            oldest = oldest.next;
        }

        this.oldest = oldest;

        if (oldest === null) {
            this.newest = null;
        }
    }

    private record(now: number) {
        let newest = this.newest;

        this.started++;

        if (newest !== null && newest.at >= now) {
            newest.count++;
            return;
        }

        this.newest = { at: now, count: 1, next: null };

        if (newest === null) {
            this.oldest = this.newest;
        }
        else {
            newest.next = this.newest;
        }
    }

    private run() {
        if (this.state === RUNNING) {
            return;
        }

        this.cancel();
        this.state = RUNNING;

        let slack = TIMER_SLACK,
            wait = 0;

        try {
            let q = this.queue,
                throttle = this.throttled,
                interval = throttle ? throttle.interval : 0,
                n = throttle ? throttle.limit : q.length,
                now = 0;

            if (interval) {
                now = Date.now();
                this.expire(now, interval);
                n -= this.started;

                if (n > 0) {
                    this.waited = false;
                }
                else {
                    wait = interval - (now - this.oldest!.at);

                    if (interval < this.timerOnly) {
                        // Leave room for the scheduler itself, a frame takes far longer than a microtask. Time since
                        // the last check overstates that after a timer or idle period, which only skips a timer
                        slack += Math.max(0, now - this.lastCheckAt);
                    }
                    else {
                        // A timer can fire 1ms early, recheck for the rest as another timer could take a whole tick
                        slack = this.waited && wait <= 1 ? 1 : 0;
                    }
                }

                this.lastCheckAt = now;
            }

            while (n > 0 && q.length) {
                let task = q.next();

                if (task) {
                    n--;

                    // Recorded first so a throwing task counts, the clock is read again as earlier tasks take time
                    if (interval) {
                        this.record(now || Date.now());
                        now = 0;
                    }

                    void task();
                }
                // Falsy tasks do not use up a throttle limit
                else if (!throttle) {
                    n--;
                }
            }
        }
        finally {
            this.state = READY;

            if (wait > slack && this.queue.length && typeof setTimeout === 'function') {
                this.wait(wait - slack);
            }
            else if (wait > 0 && this.queue.length && this.yielder) {
                this.state = SCHEDULED;
                this.yielder(this.resume);
            }
            else {
                this.schedule();
            }
        }
    }

    // Covers all but the slack of an interval, run() then checks the interval again and reschedules
    // through the scheduler until it has elapsed
    private wait(ms: number) {
        this.state = SCHEDULED;
        this.waited = true;
        this.timer = setTimeout(this.resume, Math.min(Math.ceil(ms), MAX_DELAY));
    }


    get length() {
        return this.queue.length;
    }


    add(task: Task) {
        this.queue.add(task);
        this.schedule();
        return this;
    }

    schedule() {
        if (this.state !== READY || !this.queue.length) {
            return this;
        }

        this.state = SCHEDULED;

        try {
            this.scheduler(this.task);
        }
        catch (e) {
            this.state = READY;
            throw e;
        }

        return this;
    }

    // Infinity tasks or 0ms turn the interval off
    throttle(limit: number, ms: number) {
        if (limit !== Infinity && (!Number.isInteger(limit) || limit < 1)) {
            throw new Error(`@esportsplus/queue: throttle limit must be an integer of 1 or more, received ${limit}`);
        }

        if (!Number.isFinite(ms) || ms < 0) {
            throw new Error(`@esportsplus/queue: throttle ms must be a finite number of 0 or more, received ${ms}`);
        }

        this.throttled = {
            interval: limit === Infinity ? 0 : ms,
            limit
        };

        // Pending wait was based on the previous interval
        if (this.timer !== null) {
            this.cancel();
            this.state = READY;
            this.schedule();
        }

        return this;
    }
}


export { Scheduler };