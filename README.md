# @esportsplus/queue

Zero-dependency, high-performance FIFO queue and task scheduler for JavaScript/TypeScript. Uses chunked linked-list nodes with object pooling to minimize GC pressure, and provides schedulers backed by `MessageChannel`, `queueMicrotask`, or `requestAnimationFrame`.

## Install

```bash
pnpm add @esportsplus/queue
```

## Usage

### Queue

```typescript
import queue from '@esportsplus/queue';

// Create a raw FIFO queue (default chunk size: 128)
let q = queue<string>();

q.add('a');
q.add('b');

q.next(); // 'a'
q.next(); // 'b'
q.next(); // undefined

q.length; // 0
```

Custom chunk size:

```typescript
let q = queue<number>(256);
```

### Schedulers

Schedulers wrap a queue with an automatic flush strategy. Tasks added to a scheduler are drained on the next tick of the chosen scheduling mechanism.

#### `queue.immediate()` — MessageChannel

Runs tasks in a macrotask, after the current microtask queue drains but before `setTimeout(0)`. Best for breaking up work without yielding to rendering.

```typescript
import queue from '@esportsplus/queue';

let scheduler = queue.immediate();

scheduler.add(() => console.log('runs on next macrotask'));
```

#### `queue.micro()` — queueMicrotask

Runs tasks as microtasks (same timing as `Promise.then`). Falls back to `Promise.resolve().then()` when `queueMicrotask` is unavailable.

```typescript
let scheduler = queue.micro();

scheduler.add(() => console.log('runs as microtask'));
```

#### `queue.raf()` — requestAnimationFrame

Runs tasks on the next animation frame. Falls back to `setTimeout(_, 16)` in non-browser environments.

```typescript
let scheduler = queue.raf();

scheduler.add(() => console.log('runs on next frame'));
```

### Throttling

Run at most `limit` tasks per `ms`:

```typescript
let scheduler = queue.raf().throttle(5, 1000);

// At most 5 tasks start within any 1000ms
for (let i = 0; i < 20; i++) {
    scheduler.add(() => console.log(i));
}
```

A task runs as soon as fewer than `limit` tasks have started in the last `ms`, a task that throws counts as well. Calling `throttle()` again keeps counting the tasks started before, tasks that ran while throttling was off are not counted. `throttle(Infinity, ms)` turns throttling off, `throttle(limit, 0)` turns only the interval off and still runs at most `limit` tasks per flush.

### Chaining

`add()`, `schedule()`, and `throttle()` return `this` for chaining:

```typescript
queue.immediate()
    .throttle(10, 1000)
    .add(() => doWork())
    .add(() => doMoreWork());
```

## API

### `queue<T>(preallocate?: number): Queue<T>`

Factory function. Returns a raw `Queue<T>` instance.

| Param | Type | Default | Description |
|---|---|---|---|
| `preallocate` | `number` | `128` | Chunk size — number of slots per internal linked-list node. Values below 1 use the default, any other value that is not an integer below 2^32 throws |

### `queue.immediate(): Scheduler`

Returns a `Scheduler` backed by `MessageChannel.postMessage`. In Node it keeps the process alive only while tasks are pending.

### `queue.micro(): Scheduler`

Returns a `Scheduler` backed by `queueMicrotask` (or `Promise.resolve().then` fallback).

### `queue.raf(): Scheduler`

Returns a `Scheduler` backed by `requestAnimationFrame` (or `setTimeout(_, 16)` fallback).

---

### `Queue<T>`

A chunked linked-list FIFO queue with internal node pooling.

| Member | Signature | Description |
|---|---|---|
| `length` | `get length: number` | Number of items currently in the queue |
| `add` | `(value: T) => void` | Enqueue a value |
| `clear` | `() => void` | Remove all items and release their references |
| `next` | `() => T \| undefined` | Dequeue and return the next value, or `undefined` if empty |

**Internal design:**
- Data is stored in fixed-size array chunks (`Node<T>`) linked together
- Exhausted nodes are recycled into a pool (capped at 65,536 slots per queue) and reused on the next allocation
- References are nulled on dequeue and `clear()` to avoid memory leaks

---

### `Scheduler`

Wraps a `Queue<Task>` with automatic scheduling and optional throttling.

| Member | Signature | Description |
|---|---|---|
| `length` | `get length: number` | Number of pending tasks |
| `add` | `(task: Task) => this` | Enqueue a task and trigger scheduling |
| `schedule` | `() => this` | Manually trigger a flush if tasks are pending and scheduler is idle |
| `throttle` | `(limit: number, ms: number) => this` | Start at most `limit` tasks within any `ms` (sliding window). Throws unless `limit` is an integer of 1 or more (or `Infinity`) and `ms` is a finite number of 0 or more |

**State machine:** `READY` → `SCHEDULED` → `RUNNING` → `READY`

- A flush is only scheduled when the state is `READY` and the queue is non-empty
- Re-entrant calls during `RUNNING` are no-ops; remaining items are re-scheduled after the current flush completes
- If a task throws, the scheduler recovers — state resets to `READY` and remaining tasks are re-scheduled for the next flush. The error propagates to the scheduling backend. When throttled the throwing task uses one slot, remaining tasks use the free ones
- While a throttle limit is used up the scheduler waits for the oldest counted task to leave the window. A flush never starts early
    - From `ms` of 500 on it waits on a `setTimeout`. This costs almost no CPU, but starts can be up to about 16ms late on Windows
    - Below 500 it waits on a `setTimeout` until about 16ms remain, then keeps rechecking. Starts are precise. A backlog whose counted tasks started less than about 16ms apart keeps a CPU core busy
    - `queue.raf()` waits like this for any `ms`, it rechecks once per frame, which costs almost no CPU
    - `queue.micro()` yields to the event loop between rechecks through `setImmediate`, or `MessageChannel` where that is missing. Without either of them rechecking blocks the event loop
- Falsy tasks are skipped and do not count towards a throttle limit
- Async tasks are fire-and-forget — `run()` calls `task()` synchronously and does not `await` the returned promise

---

### `Task`

```typescript
type Task = VoidFunction | (() => Promise<void>);
```

## License

MIT
