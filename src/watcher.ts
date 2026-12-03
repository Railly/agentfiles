import { realpathSync, watch, type FSWatcher } from "fs";
import { resolve } from "path";
import { setTimeout as nodeSetTimeout, clearTimeout as nodeClearTimeout } from "timers";

function scheduleTimer(callback: () => void, ms: number): ReturnType<typeof nodeSetTimeout> {
	return typeof window !== "undefined"
		? (window.setTimeout(callback, ms) as unknown as ReturnType<typeof nodeSetTimeout>)
		: nodeSetTimeout(callback, ms);
}

function cancelTimer(timer: ReturnType<typeof nodeSetTimeout>): void {
	if (typeof window !== "undefined") {
		window.clearTimeout(timer as unknown as number);
	} else {
		nodeClearTimeout(timer);
	}
}

function getWatchKey(normalizedPath: string): string {
	try {
		return realpathSync(normalizedPath);
	} catch { /* empty */
		return normalizedPath;
	}
}

export class SkillWatcher {
	private watchers: FSWatcher[] = [];
	private debounceTimer: ReturnType<typeof nodeSetTimeout> | null = null;
	private debounceMs: number;
	private onChange: () => void;
	private watchFn: typeof watch;

	constructor(debounceMs: number, onChange: () => void, watchFn: typeof watch = watch) {
		this.debounceMs = debounceMs;
		this.onChange = onChange;
		this.watchFn = watchFn;
	}

	watchPaths(paths: string[]): void {
		this.close();
		const seen = new Set<string>();
		for (const p of paths) {
			const normalized = resolve(p);
			const key = getWatchKey(normalized);
			if (seen.has(key)) continue;
			seen.add(key);
			try {
				const w = this.watchFn(normalized, { recursive: true }, () => this.scheduleUpdate());
				this.watchers.push(w);
			} catch { /* empty */ }
		}
	}

	private scheduleUpdate(): void {
		if (this.debounceTimer) cancelTimer(this.debounceTimer);
		this.debounceTimer = scheduleTimer(() => {
			this.debounceTimer = null;
			this.onChange();
		}, this.debounceMs);
	}

	close(): void {
		if (this.debounceTimer) {
			cancelTimer(this.debounceTimer);
			this.debounceTimer = null;
		}
		for (const w of this.watchers) {
			try {
				w.close();
			} catch { /* empty */ }
		}
		this.watchers = [];
	}
}
