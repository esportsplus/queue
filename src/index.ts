import { PREALLOCATE } from './constants';
import { Queue } from './queue';
import { Scheduler } from './scheduler';


// Browsers have neither ref nor unref
type Port = MessagePort & { ref?: () => void; unref?: () => void };


// A ref'd port keeps Node alive, so it is only ref'd while a message is on its way
function channel() {
    let { port1, port2 }: { port1: Port; port2: Port } = new MessageChannel(),
        pending = false,
        run: () => void;

    return (task: () => void) => {
        if (!port1.onmessage) {
            port1.onmessage = () => {
                pending = false;

                try {
                    run();
                }
                finally {
                    if (!pending) {
                        port1.unref?.();
                    }
                }
            };
        }

        pending = true;
        port1.ref?.();
        run = task;
        port2.postMessage(null);
    };
}

// Unlike a port setImmediate holds no native memory, ports are only created once they are needed
function macrotask() {
    let setImmediate = globalThis?.setImmediate;

    if (setImmediate) {
        return (task: () => void) => { setImmediate(task); };
    }

    if (typeof MessageChannel === 'undefined') {
        return null;
    }

    let post: ReturnType<typeof channel> | null = null;

    return (task: () => void) => (post ??= channel())(task);
}


const api = <T>(preallocate: number = PREALLOCATE) => {
    return new Queue<T>(preallocate);
};

api.immediate = () => {
    return new Scheduler(api(), channel());
};

api.micro = () => {
    let queueMicrotask = globalThis?.queueMicrotask,
        yielder = macrotask();

    if (queueMicrotask) {
        return new Scheduler(api(), (task) => queueMicrotask(task), yielder);
    }

    // Fallback: bind then() to resolved promise to preserve context
    let resolved = Promise.resolve();

    return new Scheduler(api(), (task) => void resolved.then(task), yielder);
};

api.raf = () => {
    let requestAnimationFrame = globalThis?.requestAnimationFrame;

    if (requestAnimationFrame) {
        return new Scheduler(api(), (task) => requestAnimationFrame(task), null, Infinity);
    }

    return new Scheduler(api(), (task) => setTimeout(task, 16), null, Infinity);
};


export default api;
export type { Queue, Scheduler };