import { mock } from "bun:test";
import { strict as assert } from "node:assert";

type Provider = { resolveWebviewView: (view: unknown) => void };
const providers = new Map<string, Provider>();
let changeConfig!: (event: { affectsConfiguration: (key: string) => boolean }) => void;
let resolvePopular!: (skills: unknown[]) => void;
const pendingPopular = new Promise<unknown[]>((resolve) => { resolvePopular = resolve; });

mock.module("vscode", () => ({
	window: { registerWebviewViewProvider: (id: string, provider: Provider) => { providers.set(id, provider); } },
	commands: { registerCommand: () => undefined },
	workspace: {
		getConfiguration: () => ({ get: (key: string) => key === "watchEnabled" ? false : undefined }),
		onDidChangeConfiguration: (handler: typeof changeConfig) => { changeConfig = handler; },
	},
}));
mock.module("../../src/scanner", () => ({
	scanAll: () => new Map(),
	getInstalledTools: () => [],
}));
mock.module("../../src/conversations/parser", () => ({
	parseAllConversationsSync: () => [],
}));
mock.module("../../src/skillkit", () => ({
	isSkillkitAvailable: () => false,
	runSkillkitJson: () => null,
}));
mock.module("../../src/marketplace", () => ({
	fetchSkillContent: async () => null,
	getPopularSkills: () => pendingPopular,
	installSkillAsync: async () => ({ success: false, output: "" }),
	removeSkillAsync: async () => ({ success: false, output: "" }),
	searchSkills: async () => [],
}));

const { activateRichUi } = await import("../src/rich-extension");
const store = activateRichUi({ subscriptions: [], globalState: { get: () => [], update: () => undefined } } as never);

function makePanel(id: string) {
	const messages: Record<string, unknown>[] = [];
	let receive!: (msg: Record<string, unknown>) => void;
	const view = {
		webview: {
			html: "",
			options: {},
			onDidReceiveMessage: (handler: typeof receive) => { receive = handler; },
			postMessage: async (msg: Record<string, unknown>) => { messages.push(msg); return true; },
		},
		onDidChangeVisibility: () => undefined,
	};
	providers.get("agentfiles." + id)!.resolveWebviewView(view);
	return { messages, send: (msg: Record<string, unknown>) => receive(msg) };
}

const marketplace = makePanel("marketplace");
const library = makePanel("library");
const sessions = makePanel("sessions");
marketplace.send({ type: "marketplaceInit" });
library.send({ type: "search", query: "test" });

resolvePopular([{ name: "example" }]);
await new Promise<void>((resolve) => setImmediate(resolve));
assert.equal(library.messages.filter((message) => message.type === "marketplaceResults").length, 0);
assert.equal(marketplace.messages.filter((message) => message.type === "marketplaceResults").length, 1);
assert.equal(library.messages.filter((message) => message.type === "updateSkills").length, 1);

sessions.send({ type: "convSearch", query: "synthetic" });
assert.equal(sessions.messages.filter((message) => message.type === "updateConversations").length, 1);
marketplace.send({ type: "marketplaceSearch", query: "a" });
changeConfig({ affectsConfiguration: (key) => key === "agentfiles" });
assert.equal(library.messages.filter((message) => message.type === "updateSkills").length, 2);
assert.equal(marketplace.messages.filter((message) => message.type === "updateSkills").length, 0);
await store.refreshAll();
assert.equal(sessions.messages.filter((message) => message.type === "conversationsLoading").length, 1);
assert.equal(marketplace.messages.filter((message) => message.type === "conversationsLoading").length, 0);
