import { POOL_SLOTS, PREALLOCATE } from './constants';


class Node<T> {
    data: (T | undefined)[];
    next: Node<T> | null = null;

    constructor(size: number) {
        this.data = new Array<T | undefined>(size);
    }
}

class Queue<T> {
    private head: Node<T> | null = null;
    private headIndex = 0;
    private pool: Node<T> | null = null;
    private pooled = 0;
    private poolLimit: number;
    private preallocate: number;
    private size = 0;
    private tail: Node<T> | null = null;
    private tailIndex = 0;


    constructor(preallocate: number) {
        if (preallocate < 1) {
            preallocate = PREALLOCATE;
        }

        // Longest array is 2^32 - 1
        if (!Number.isInteger(preallocate) || preallocate >= 2 ** 32) {
            throw new Error(`@esportsplus/queue: preallocate must be an integer below 2^32, received ${preallocate}`);
        }

        this.poolLimit = Math.max(1, Math.floor(POOL_SLOTS / preallocate));
        this.preallocate = preallocate;
    }


    private allocate(): Node<T> {
        let node = this.pool;

        if (node) {
            this.pool = node.next;
            this.pooled--;
            node.next = null;
            return node;
        }

        return new Node<T>(this.preallocate);
    }

    private release(node: Node<T>) {
        // Pool is full, let GC take the node so a burst does not pin its peak memory
        if (this.pooled >= this.poolLimit) {
            return;
        }

        node.next = this.pool;
        this.pool = node;
        this.pooled++;
    }


    get length() {
        return this.size;
    }


    add(value: T) {
        let preallocate = this.preallocate,
            size = this.size,
            tail = this.tail,
            tailIndex = this.tailIndex;

        // First element
        if (tail === null) {
            tail = this.head = this.tail = this.allocate();
            tailIndex = 0;
        }
        // Reuse existing node if empty
        else if (size === 0) {
            tailIndex = 0;
            this.headIndex = 0;
        }
        // Current node full, get next from pool or allocate
        else if (tailIndex === preallocate) {
            tail = tail.next = this.allocate();
            tailIndex = 0;
            this.tail = tail;
        }

        tail.data[tailIndex] = value;
        this.tailIndex = tailIndex + 1;
        this.size = size + 1;
    }

    clear() {
        let head = this.head;

        // A lone node is wiped and kept, it costs less than allocating a replacement. Several nodes are
        // dropped: pooling them as is would retain every value, and wiping them scales with length
        if (head !== null && head === this.tail) {
            let data = head.data;

            for (let i = this.headIndex, n = this.tailIndex; i < n; i++) {
                data[i] = undefined;
            }
        }
        else {
            this.head = null;
            this.tail = null;
        }

        this.headIndex = 0;
        this.size = 0;
        this.tailIndex = 0;
    }

    next(): T | undefined {
        let size = this.size;

        if (size === 0) {
            return undefined;
        }

        let head = this.head!,
            headIndex = this.headIndex,
            preallocate = this.preallocate,
            value = head.data[headIndex];

        head.data[headIndex] = undefined;
        headIndex++;
        size--;

        // Current node exhausted, move to next
        if (headIndex === preallocate) {
            let next = head.next;

            this.release(head);
            this.head = next;
            headIndex = 0;

            if (next === null) {
                this.tail = null;
                this.tailIndex = 0;
            }
        }

        this.headIndex = headIndex;
        this.size = size;

        return value;
    }
}


export { Queue };