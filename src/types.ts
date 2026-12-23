// Tasks started in the same millisecond
type Start = { at: number; count: number; next: Start | null };

type Task = VoidFunction | (() => Promise<void>);


export type { Start, Task };