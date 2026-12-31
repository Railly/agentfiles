import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("VS Code mutations update visible panels; hidden panels catch up on show", () => {
	// Keep the extension-host mocks out of other tests and never scan the user's home.
	const home = mkdtempSync(join(tmpdir(), "agentfiles-command-refresh-"));
	try {
		const result = Bun.spawnSync([process.execPath, "--tsconfig-override=./tsconfig.json", "tests/command-refresh.fixture.ts"], {
			cwd: join(import.meta.dir, "../vscode"),
			env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, AGENTFILES_TEST_HOME: home },
			stdout: "pipe", stderr: "pipe",
		});
		expect(result.exitCode, result.stderr.toString()).toBe(0);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
