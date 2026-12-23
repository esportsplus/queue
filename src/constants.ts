// Largest delay setTimeout accepts, anything above fires immediately
const MAX_DELAY = 2147483647;

// Slots kept for reuse per queue (512KB at 8 bytes per slot)
const POOL_SLOTS = 65536;

// Default slots per queue node
const PREALLOCATE = 128;

const READY = 0;

const RUNNING = 1;

const SCHEDULED = 2;

// From this interval on a timer that fires a tick late costs at most about 3% of the rate, rechecking costs far more CPU
const TIMER_ONLY = 500;

// Timers can fire a whole tick late ( about 15.6ms on Windows ), stopping this many ms short absorbs it
const TIMER_SLACK = 16;


export { MAX_DELAY, POOL_SLOTS, PREALLOCATE, READY, RUNNING, SCHEDULED, TIMER_ONLY, TIMER_SLACK };