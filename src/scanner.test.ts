import { describe, expect, mock, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	type FSWatcher,
	type WatchListener,
	type WatchOptions,
} from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { setTimeout as scheduleTimer, clearTimeout as cancelTimer } from "timers";
import { DEFAULT_SETTINGS, type ChopsSettings } from "./types";

let existingObsidian: Record<string, unknown> = {};
try {
	existingObsidian = { ...(await import("obsidian")) };
} catch {
	// obsidian only ships type definitions until mocked in tests
}

function parseSimpleYaml(raw: string): Record<string, unknown> {
	const result: Record<string, unknown> = {};
	for (const line of raw.split(/\r?\n/)) {
		const idx = line.indexOf(":");
		if (idx === -1) continue;
		const key = line.slice(0, idx).trim();
		const value = line.slice(idx + 1).trim();
		if (key) result[key] = value;
	}
	return result;
}

await mock.module("obsidian", () => ({
	...existingObsidian,
	requestUrl: existingObsidian.requestUrl ?? (async () => ({})),
	parseYaml: parseSimpleYaml,
}));

function makeSettings(overrides: Partial<ChopsSettings> = {}): ChopsSettings {
	return {
		...DEFAULT_SETTINGS,
		tools: {},
		favorites: [],
		collections: {},
		customScanPaths: [],
		projectScanEnabled: false,
		projectsHomeDir: "",
		...overrides,
	};
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolvePromise) => scheduleTimer(resolvePromise, ms));
}

describe("getWatchPaths custom scan paths", () => {
	test("includes existing supported skill directories below custom roots when project scanning is disabled", async () => {
		const { getWatchPaths } = await import("./scanner");
		const fixture = mkdtempSync(join(tmpdir(), "agentfiles-watch-custom-"));
		try {
			const customRoot = join(fixture, "custom-vault");
			const claudeSkills = join(customRoot, ".claude", "skills");
			const claudeCommands = join(customRoot, ".claude", "commands");
			const claudeAgents = join(customRoot, ".claude", "agents");
			const cursorSkills = join(customRoot, ".cursor", "skills");
			const codexSkills = join(customRoot, ".codex", "skills");

			mkdirSync(claudeSkills, { recursive: true });
			mkdirSync(claudeCommands, { recursive: true });
			mkdirSync(claudeAgents, { recursive: true });
			mkdirSync(cursorSkills, { recursive: true });
			mkdirSync(codexSkills, { recursive: true });

			const missingRoot = join(fixture, "does-not-exist");
			const partialRoot = join(fixture, "partial-root");
			const partialSkills = join(partialRoot, ".claude", "skills");
			mkdirSync(partialSkills, { recursive: true });

			const settings = makeSettings({
				projectScanEnabled: false,
				customScanPaths: [customRoot, missingRoot, partialRoot],
			});

			const watchPaths = getWatchPaths(settings);
			const customWatchPaths = watchPaths.filter((p) => p.startsWith(resolve(fixture)));

			expect(customWatchPaths).toEqual([
				resolve(claudeSkills),
				resolve(claudeCommands),
				resolve(claudeAgents),
				resolve(cursorSkills),
				resolve(codexSkills),
				resolve(partialSkills),
			]);
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});

	test("normalizes and deduplicates duplicate, overlapping, and symlinked watch paths", async () => {
		const { getWatchPaths } = await import("./scanner");
		const fixture = mkdtempSync(join(tmpdir(), "agentfiles-watch-dedupe-"));
		try {
			const projectsHome = join(fixture, "projects");
			const projectRoot = join(projectsHome, "my-app");
			const skillsDir = join(projectRoot, ".claude", "skills");
			mkdirSync(skillsDir, { recursive: true });

			const symlinkRoot = join(fixture, "my-app-link");
			symlinkSync(projectRoot, symlinkRoot, "dir");

			const settings = makeSettings({
				projectScanEnabled: false,
				customScanPaths: [
					projectRoot,
					`${projectRoot}/`,
					join(projectRoot, "..", "my-app", "."),
					symlinkRoot,
				],
			});

			const customOnlyPaths = getWatchPaths(settings).filter((p) =>
				p.startsWith(resolve(fixture)),
			);
			expect(customOnlyPaths).toEqual([resolve(skillsDir)]);

			const overlappingSettings = makeSettings({
				projectScanEnabled: true,
				projectsHomeDir: projectsHome,
				customScanPaths: [
					projectRoot,
					`${projectRoot}/`,
					join(projectRoot, "..", "my-app", "."),
					symlinkRoot,
				],
			});

			const watchPaths = getWatchPaths(overlappingSettings);
			const matching = watchPaths.filter((p) => p.startsWith(resolve(fixture)));

			expect(matching).toEqual([resolve(skillsDir)]);
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});
});

describe("SkillWatcher custom scan path updates", () => {
	test("does not create duplicate watchers for duplicate or unnormalized paths", async () => {
		const { SkillWatcher } = await import("./watcher");
		const fixture = mkdtempSync(join(tmpdir(), "agentfiles-watcher-dedupe-"));
		try {
			const skillsDir = join(fixture, "custom", ".claude", "skills");
			mkdirSync(skillsDir, { recursive: true });
			const symlinkDir = join(fixture, "skills-link");
			symlinkSync(skillsDir, symlinkDir, "dir");

			const watchedPaths: string[] = [];
			let closeCount = 0;
			const fakeWatch = ((
				path: string,
				_options?: WatchOptions,
				_listener?: WatchListener<string>,
			) => {
				watchedPaths.push(path);
				return {
					close: () => {
						closeCount += 1;
					},
				} as unknown as FSWatcher;
			}) as unknown as typeof import("fs").watch;

			const watcher = new SkillWatcher(25, () => {}, fakeWatch);
			watcher.watchPaths([
				skillsDir,
				`${skillsDir}/`,
				join(skillsDir, "..", "skills"),
				symlinkDir,
			]);

			expect(watchedPaths).toEqual([resolve(skillsDir)]);
			watcher.close();
			expect(closeCount).toBe(1);
		} finally {
			rmSync(fixture, { recursive: true, force: true });
		}
	});

	test("triggers refreshes on addition, modification, and deletion under a custom root", async () => {
		const { getWatchPaths, scanAll } = await import("./scanner");
		const { SkillWatcher } = await import("./watcher");
		const fixture = mkdtempSync(join(tmpdir(), "agentfiles-watcher-live-"));
		let watcher: InstanceType<typeof SkillWatcher> | null = null;

		try {
			const customRoot = join(fixture, "vault");
			const skillsDir = join(customRoot, ".claude", "skills");
			mkdirSync(skillsDir, { recursive: true });

			const settings = makeSettings({
				projectScanEnabled: false,
				customScanPaths: [customRoot],
			});

			let refreshCount = 0;
			let waiters: Array<() => void> = [];
			const notifyWaiters = () => {
				const pending = waiters;
				waiters = [];
				for (const fn of pending) fn();
			};

			const waitForState = async (
				predicate: () => boolean,
				timeoutMs = 5000,
			): Promise<void> => {
				const startRefreshes = refreshCount;
				const deadline = Date.now() + timeoutMs;
				while (Date.now() < deadline) {
					if (refreshCount > startRefreshes && predicate()) return;
					const remaining = deadline - Date.now();
					if (remaining <= 0) break;
					await new Promise<void>((resolveWait) => {
						const timer = scheduleTimer(() => {
							waiters = waiters.filter((w) => w !== onRefresh);
							resolveWait();
						}, Math.min(remaining, 100));
						const onRefresh = () => {
							cancelTimer(timer);
							resolveWait();
						};
						waiters.push(onRefresh);
					});
				}
				throw new Error(
					`Timed out waiting for watcher refresh (refreshes=${refreshCount - startRefreshes})`,
				);
			};

			const watchPaths = getWatchPaths(settings).filter((p) =>
				p.startsWith(resolve(fixture)),
			);
			expect(watchPaths).toEqual([resolve(skillsDir)]);

			// Let directory creation settle before attaching the OS watcher.
			await sleep(50);

			let latestItems = scanAll(settings);
			watcher = new SkillWatcher(40, () => {
				refreshCount += 1;
				latestItems = scanAll(settings);
				notifyWaiters();
			});
			watcher.watchPaths(watchPaths);
			await sleep(50);

			const findSkill = (name: string) =>
				Array.from(latestItems.values()).find((item) => item.name === name);

			// Addition
			const skillDir = join(skillsDir, "custom-demo");
			const skillFile = join(skillDir, "SKILL.md");
			const addWait = waitForState(
				() => findSkill("Custom Demo")?.description === "Initial version",
			);
			mkdirSync(skillDir, { recursive: true });
			writeFileSync(
				skillFile,
				"---\nname: Custom Demo\ndescription: Initial version\n---\n\n# Custom Demo\n",
				"utf-8",
			);
			await addWait;
			expect(findSkill("Custom Demo")?.description).toBe("Initial version");

			// Modification
			const modWait = waitForState(
				() => findSkill("Custom Demo")?.description === "Updated version",
			);
			writeFileSync(
				skillFile,
				"---\nname: Custom Demo\ndescription: Updated version\n---\n\n# Custom Demo\n\nEdited body.\n",
				"utf-8",
			);
			await modWait;
			expect(findSkill("Custom Demo")?.description).toBe("Updated version");

			// Deletion
			const delWait = waitForState(() => findSkill("Custom Demo") === undefined);
			rmSync(skillDir, { recursive: true, force: true });
			await delWait;
			expect(findSkill("Custom Demo")).toBeUndefined();
		} finally {
			watcher?.close();
			rmSync(fixture, { recursive: true, force: true });
		}
	}, 20000);
});
