import { mock } from "bun:test";
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

assert.equal(homedir(), process.env.AGENTFILES_TEST_HOME, "run through the isolated test wrapper");
const skillDir = join(homedir(), "skills");
function writeSkill(name: string, description: string) {
	const path = join(skillDir, name, "SKILL.md");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `---\nname: ${name}\ndescription: ${description}\n---\n`);
}

type Callback = () => void | Promise<void>;
type Provider = { resolveWebviewView: (view: unknown) => void };
const providers = new Map<string, Provider>();
const commands = new Map<string, Callback>();
let input = "";
let acceptPick!: Callback;
const skill = { name: "example-install", source: "test/skills", installs: 1 };
function recordInstall(installed: boolean) {
	const lock = join(homedir(), ".agents", ".skill-lock.json");
	mkdirSync(dirname(lock), { recursive: true });
	writeFileSync(lock, JSON.stringify({ skills: installed ? { [skill.name]: {} } : {} }));
}

mock.module("vscode", () => ({
	commands: { registerCommand: (id: string, fn: Callback) => commands.set(id, fn) },
	window: {
		registerWebviewViewProvider: (id: string, provider: Provider) => providers.set(id, provider),
		showInputBox: () => input,
		showQuickPick: (items: unknown[], opts: { canPickMany?: boolean }) => opts.canPickMany ? items : items[0],
		showWarningMessage: () => "Remove",
		showInformationMessage: () => undefined,
		showTextDocument: () => undefined,
		withProgress: (_opts: unknown, run: Callback) => run(),
		createQuickPick: () => ({
			show() {}, hide() {}, onDidChangeValue() {},
			selectedItems: [{ skill }],
			onDidAccept: (fn: Callback) => { acceptPick = fn; },
		}),
	},
	workspace: { getConfiguration: () => ({ get: () => false }), onDidChangeConfiguration: () => undefined },
	Uri: { file: (path: string) => path }, ProgressLocation: { Notification: 15 },
}));
mock.module("../../src/tool-configs", () => ({
	clearInstallCache: () => undefined,
	TOOL_CONFIGS: [{
		id: "claude-code", name: "Claude Code", color: "blue", isInstalled: () => true, agentPaths: [],
		paths: [{ baseDir: skillDir, type: "skill", pattern: "directory-with-skillmd" }],
	}],
}));
mock.module("../../src/skillkit", () => ({ isSkillkitAvailable: () => false }));
mock.module("../../src/marketplace", () => ({
	TOOL_TO_AGENT: { "claude-code": "claude-code" }, VALID_AGENTS: [{ id: "claude-code", label: "Claude Code" }],
	formatInstalls: String,
	getPopularSkills: async () => [{ ...skill, installed: existsSync(join(skillDir, skill.name, "SKILL.md")) }],
	installSkillAsync: async () => { writeSkill(skill.name, "original"); recordInstall(true); return { success: true }; },
	updateAllSkillsAsync: async () => { writeSkill(skill.name, "updated by command"); return { success: true, count: 1 }; },
	removeSkillAsync: async (name: string) => { unlinkSync(join(skillDir, name, "SKILL.md")); if (name === skill.name) recordInstall(false); return { success: true }; },
}));

let session = "initial";
let finishStartup!: () => void;
const startup = new Promise<void>((resolve) => { finishStartup = resolve; });
mock.module("../../src/conversations/parser", () => ({
	parseAllConversationsSync: () => {
		finishStartup();
		return [{ uuid: "session", title: session, project: "example", messageCount: 0, messages: [] }];
	},
}));

const { activate } = await import("../src/extension");
await activate({ subscriptions: [], globalState: { get: () => [] } } as never);
await startup; // Let the initial asynchronous conversation render finish first.

function resolvePanel(id: string) {
	const messages: Array<{ type: string; skills?: Array<{ installed: boolean }> }> = [];
	let changed!: Callback;
	let receive!: (message: Record<string, unknown>) => void;
	const view = {
		visible: true,
		webview: {
			html: "",
			onDidReceiveMessage(fn: typeof receive) { receive = fn; },
			postMessage(msg: typeof messages[number]) { messages.push(msg); },
		},
		onDidChangeVisibility: (fn: Callback) => { changed = fn; },
	};
	providers.get("agentfiles." + id)!.resolveWebviewView(view);
	return {
		view, messages,
		async send(msg: Record<string, unknown>) { receive(msg); await new Promise<void>((r) => setImmediate(r)); },
		setVisible(visible: boolean) { view.visible = visible; changed(); },
	};
}
const libraryPanel = resolvePanel("library");
const library = libraryPanel.view;
const dashboard = resolvePanel("dashboard").view;
const sessions = resolvePanel("sessions");
const marketplacePanel = resolvePanel("marketplace");
const marketplace = marketplacePanel.view;
const run = (id: string) => commands.get("agentfiles." + id)!();
async function checkMarketplace(installed: boolean) {
	// A newly rendered Marketplace document requests its initial data from the host.
	assert.ok(marketplace.webview.html.includes("V.postMessage({type:'marketplaceInit'})"));
	await marketplacePanel.send({ type: "marketplaceInit" });
	const last = marketplacePanel.messages.at(-1)!;
	assert.equal(last.type, "marketplaceResults");
	assert.equal(last.skills?.[0].installed, installed);
}
const checkCount = (n: number) => assert.ok(dashboard.webview.html.includes(`class="sv">${n}</div><div class="sl">Skills`));

writeSkill("manual-refresh", "manual file change");
session = "visible session updated";
const marketplaceBefore = marketplace.webview.html;
await run("refresh");
assert.ok(library.webview.html.includes("manual-refresh"), "refresh should show the new file in Library");
checkCount(1);
assert.ok(sessions.view.webview.html.includes(session));
assert.notEqual(marketplace.webview.html, marketplaceBefore, "refresh should reload Marketplace's install state");

sessions.setVisible(false);
const hiddenHtml = sessions.view.webview.html;
session = "new hidden session";
input = "created-by-command";
await run("createSkill");
assert.ok(library.webview.html.includes(input));
checkCount(2);

await run("browseMarketplace");
await acceptPick();
assert.ok(library.webview.html.includes(skill.name));
checkCount(3);
await checkMarketplace(true);

await run("updateAllSkills");
assert.ok(library.webview.html.includes("updated by command"));

input = skill.name;
await run("removeSkillByName");
assert.ok(!library.webview.html.includes(skill.name));
checkCount(2);
await checkMarketplace(false);
assert.equal(sessions.view.webview.html, hiddenHtml, "do not replace a hidden webview");
sessions.setVisible(true);
assert.ok(sessions.view.webview.html.includes(session), "show uses the latest store state");

// Webview actions must use the same refresh path as command-palette actions.
await marketplacePanel.send({ type: "marketplaceInstall", source: skill.source, agents: ["claude-code"], skillName: skill.name });
assert.ok(library.webview.html.includes(skill.name));
await marketplacePanel.send({ type: "marketplaceUninstall", skillName: skill.name });
assert.ok(!library.webview.html.includes(skill.name));

const createdId = library.webview.html.match(/data-id="([^"]+)"[^>]+data-n="created-by-command"/)?.[1];
assert.ok(createdId);
await libraryPanel.send({ type: "deleteSkill", id: createdId });
assert.ok(!library.webview.html.includes("created-by-command"));
checkCount(1);
