import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("routes delayed marketplace replies and shared updates to the correct panels", () => {
	const home = mkdtempSync(join(tmpdir(), "agentfiles-panel-test-"));
	try {
		const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "../vscode/tests/rich-extension.fixture.ts")], {
			env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home },
			stdout: "pipe",
			stderr: "pipe",
		});
		expect(result.exitCode, result.stderr.toString()).toBe(0);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
