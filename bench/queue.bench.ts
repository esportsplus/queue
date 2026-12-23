import { test } from 'vitest';
import api from '../src/index';


let burst = api<number>(),
    clear = api<number>(),
    pingpong = api<number>(),
    steady = api<number>();


for (let i = 0; i < 1000; i++) {
    steady.add(i);
}


test('Queue', async ({ bench }) => {
    await bench.compare(
        bench('add + next, empty queue', () => {
            pingpong.add(1);
            pingpong.next();
        }),
        bench('add + next, 1000 queued', () => {
            steady.add(1);
            steady.next();
        }),
        bench('add 1000, drain', () => {
            for (let i = 0; i < 1000; i++) {
                burst.add(i);
            }

            while (burst.length) {
                burst.next();
            }
        }),
        bench('add 1000, clear', () => {
            for (let i = 0; i < 1000; i++) {
                clear.add(i);
            }

            clear.clear();
        })
    );
});

test('Scheduler', async ({ bench }) => {
    let micro = api.micro();

    await bench.compare(
        bench('micro, 1 task', () => new Promise<void>((resolve) => {
            micro.add(resolve);
        })),
        bench('micro, 100 tasks', () => new Promise<void>((resolve) => {
            for (let i = 1; i < 100; i++) {
                micro.add(() => {});
            }

            micro.add(resolve);
        }))
    );
});
