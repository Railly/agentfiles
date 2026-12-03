import {
	existsSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "fs";
import { join, basename, extname, relative, resolve, sep } from "path";
import { homedir } from "os";
import { parseYaml } from "obsidian";
import { createHash } from "crypto";
import { TOOL_CONFIGS, clearInstallCache } from "./tool-configs";
import { isScannableMarkdownFile } from "./scanner-ignore";
import type { SkillItem, SkillPath, SkillType, NamingMode, ScanPattern, ChopsSettings, ToolConfig } from "./types";

function hashPath(p: string): string {
	return createHash("sha256").update(p).digest("hex").slice(0, 12);
}

function parseFrontmatter(raw: string): {
	frontmatter: Record<string, unknown>;
	content: string;
} {
	const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
	if (!match) {
		return { frontmatter: {}, content: raw };
	}
	try {
		const parsed: unknown = parseYaml(match[1]);
		return {
			frontmatter: typeof parsed === "object" && parsed ? (parsed as Record<string, unknown>) : {},
			content: match[2],
		};
	} catch { /* empty */
		return { frontmatter: {}, content: raw };
	}
}

function extractName(
	frontmatter: Record<string, unknown>,
	content: string,
	filePath: string,
	namingMode: NamingMode = "auto",
	type: SkillType = "skill"
): string {
	if (type === "command") {
		if (typeof frontmatter.name === "string" && frontmatter.name) {
			return frontmatter.name;
		}
		const name = basename(filePath, extname(filePath));
		return name;
	}
	if (namingMode === "auto") {
		if (typeof frontmatter.name === "string" && frontmatter.name) {
			return frontmatter.name;
		}
		const h1 = content.match(/^#\s+(.+)$/m);
		if (h1) return h1[1].trim();
	}
	const name = basename(filePath, extname(filePath));
	if (name === "SKILL") return basename(join(filePath, ".."));
	return name;
}

function scanDirectoryWithSkillMd(
	baseDir: string,
	type: SkillType,
	toolId: string,
	namingMode: NamingMode = "auto",
	depth: number = 0
): SkillItem[] {
	if (!existsSync(baseDir) || depth > 3) return [];
	const items: SkillItem[] = [];

	for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
		const fullPath = join(baseDir, entry.name);
		const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(fullPath, { throwIfNoEntry: false })?.isDirectory());
		if (!isDir) continue;
		const skillFile = join(fullPath, "SKILL.md");
		if (existsSync(skillFile)) {
			const item = parseSkillFile(skillFile, type, toolId, "directory-with-skillmd", namingMode);
			if (item) items.push(item);
		} else {
			items.push(...scanDirectoryWithSkillMd(fullPath, type, toolId, namingMode, depth + 1));
		}
	}
	return items;
}

function scanFlatMd(
	baseDir: string,
	type: SkillType,
	toolId: string,
	namingMode: NamingMode = "auto"
): SkillItem[] {
	if (!existsSync(baseDir)) return [];
	const items: SkillItem[] = [];

	for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
		const fullPath = join(baseDir, entry.name);
		const isDir = entry.isDirectory() || (entry.isSymbolicLink() && statSync(fullPath, { throwIfNoEntry: false })?.isDirectory());

		if (isDir) {
			const skillFile = join(fullPath, "SKILL.md");
			if (existsSync(skillFile)) {
				const item = parseSkillFile(skillFile, type, toolId, "flat-md", namingMode);
				if (item) items.push(item);
				continue;
			}
			const mdFiles = readdirSync(fullPath).filter(isScannableMarkdownFile);
			const preferred =
				mdFiles.find(
					(f) => f.toLowerCase() === `${entry.name.toLowerCase()}.md`
				) || mdFiles[0];
			if (preferred) {
				const item = parseSkillFile(
					join(fullPath, preferred),
					type,
					toolId,
					"flat-md",
					namingMode
				);
				if (item) items.push(item);
			}
			continue;
		}

		if (!isScannableMarkdownFile(entry.name)) continue;
		const item = parseSkillFile(fullPath, type, toolId, "flat-md", namingMode);
		if (item) items.push(item);
	}
	return items;
}

function scanMdc(
	baseDir: string,
	type: SkillType,
	toolId: string,
	namingMode: NamingMode = "auto"
): SkillItem[] {
	if (!existsSync(baseDir)) return [];
	const items: SkillItem[] = [];

	for (const entry of readdirSync(baseDir, { withFileTypes: true })) {
		if (!entry.name.endsWith(".mdc") && !entry.name.endsWith(".md")) continue;
		if (entry.isDirectory()) continue;
		const item = parseSkillFile(join(baseDir, entry.name), type, toolId, "mdc", namingMode);
		if (item) items.push(item);
	}
	return items;
}

function parseSkillFile(
	filePath: string,
	type: SkillType,
	toolId: string,
	_pattern: ScanPattern = "directory-with-skillmd",
	namingMode: NamingMode = "auto"
): SkillItem | null {
	try {
		const raw = readFileSync(filePath, "utf-8");
		const stat = statSync(filePath);
		const { frontmatter, content } = parseFrontmatter(raw);
		const name = extractName(frontmatter, content, filePath, namingMode, type);
		const description =
			typeof frontmatter.description === "string"
				? frontmatter.description
				: "";
		const globs =
			typeof frontmatter.globs === "string"
				? frontmatter.globs
				: Array.isArray(frontmatter.globs)
					? frontmatter.globs.join(",")
					: undefined;
		const alwaysApply =
			typeof frontmatter.alwaysApply === "boolean"
				? frontmatter.alwaysApply
				: undefined;

		let realPath: string;
		try {
			realPath = realpathSync(filePath);
		} catch { /* empty */
			realPath = filePath;
		}

		return {
			id: hashPath(realPath),
			name,
			description,
			type,
			tools: [toolId],
			filePath,
			realPath,
			dirPath: join(filePath, ".."),
			content: raw,
			frontmatter,
			globs,
			alwaysApply,
			lastModified: stat.mtimeMs,
			fileSize: stat.size,
			isFavorite: false,
			collections: [],
		};
	} catch { /* empty */
		return null;
	}
}

function scanPath(sp: SkillPath, toolId: string, namingMode: NamingMode = "auto"): SkillItem[] {
	switch (sp.pattern) {
		case "directory-with-skillmd":
			return scanDirectoryWithSkillMd(sp.baseDir, sp.type, toolId, namingMode);
		case "flat-md":
			return scanFlatMd(sp.baseDir, sp.type, toolId, namingMode);
		case "mdc":
			return scanMdc(sp.baseDir, sp.type, toolId, namingMode);
	}
}

const PROJECT_SKILL_DIRS: readonly { sub: string; type: SkillType; pattern: ScanPattern }[] = [
	{ sub: ".claude/skills", type: "skill", pattern: "directory-with-skillmd" },
	{ sub: ".claude/commands", type: "command", pattern: "flat-md" },
	{ sub: ".claude/agents", type: "agent", pattern: "flat-md" },
	{ sub: ".cursor/skills", type: "skill", pattern: "directory-with-skillmd" },
	{ sub: ".codex/skills", type: "skill", pattern: "directory-with-skillmd" },
];

function scanProjectSkills(projectRoot: string, toolId: string): SkillItem[] {
	const results: SkillItem[] = [];
	for (const dir of PROJECT_SKILL_DIRS) {
		const fullPath = join(projectRoot, dir.sub);
		if (!existsSync(fullPath)) continue;
		const sp: SkillPath = { baseDir: fullPath, type: dir.type, pattern: dir.pattern };
		results.push(...scanPath(sp, toolId));
	}
	return results;
}

function getProjectsHomeDir(settings: ChopsSettings): string {
	return settings.projectsHomeDir || homedir();
}

function scanToolProjectPaths(
	projectRoot: string,
	tool: ToolConfig
): SkillItem[] {
	const home = homedir();
	const results: SkillItem[] = [];
	for (const sp of [...tool.paths, ...tool.agentPaths]) {
		const rel = relative(home, sp.baseDir);
		if (rel.startsWith("..") || rel.startsWith("/")) continue;
		const projectPath = join(projectRoot, rel);
		if (!existsSync(projectPath)) continue;
		try {
			results.push(...scanPath({ ...sp, baseDir: projectPath }, tool.id));
		} catch { /* permission errors, broken symlinks, etc */ }
	}
	return results;
}

function scanProjectRoots(settings: ChopsSettings): { items: SkillItem[]; toolId: string }[] {
	const homeDir = getProjectsHomeDir(settings);
	if (!existsSync(homeDir)) return [];

	const results: { items: SkillItem[]; toolId: string }[] = [];
	try {
		const SKIP_DIRS = new Set(["node_modules", ".Trash", "Library", "Applications", "Music", "Movies", "Pictures", "Public"]);
		for (const entry of readdirSync(homeDir, { withFileTypes: true })) {
			if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
			if (SKIP_DIRS.has(entry.name)) continue;
			const projectPath = join(homeDir, entry.name);
			for (const tool of TOOL_CONFIGS) {
				if (!tool.isInstalled()) continue;
				const toolSettings = settings.tools[tool.id];
				if (toolSettings && !toolSettings.enabled) continue;
				const items = scanToolProjectPaths(projectPath, tool);
				if (items.length > 0) {
					results.push({ items, toolId: tool.id });
				}
			}
		}
	} catch { /* permission errors, etc */ }
	return results;
}

export function getProjectName(filePath: string, projectsHomeDir: string): string {
	const homeDir = projectsHomeDir || homedir();
	if (!filePath.startsWith(homeDir + sep)) return "global";
	const rest = filePath.slice(homeDir.length + 1);
	const parts = rest.split(sep);
	if (parts.length > 1 && !parts[0].startsWith(".")) {
		return parts[0];
	}
	return "global";
}

export function scanAll(settings: ChopsSettings): Map<string, SkillItem> {
	clearInstallCache();
	const namingMode = settings.namingMode || "auto";
	const items = new Map<string, SkillItem>();
	const nameMap = new Map<string, string>();

	function addItem(item: SkillItem, toolId: string): void {
		const existingById = items.get(item.id);
		if (existingById) {
			if (!existingById.tools.includes(toolId)) {
				existingById.tools.push(toolId);
			}
			return;
		}

		const existingId = nameMap.get(item.name);
		if (existingId) {
			const existing = items.get(existingId);
			if (existing && !existing.tools.includes(toolId)) {
				existing.tools.push(toolId);
			}
			return;
		}

		item.isFavorite = settings.favorites.includes(item.id);
		for (const [colName, colIds] of Object.entries(settings.collections)) {
			if (colIds.includes(item.id)) {
				item.collections.push(colName);
			}
		}
		items.set(item.id, item);
		nameMap.set(item.name, item.id);
	}

	for (const tool of TOOL_CONFIGS) {
		if (!tool.isInstalled()) continue;
		const toolSettings = settings.tools[tool.id];
		if (toolSettings && !toolSettings.enabled) continue;

		const allPaths = [...tool.paths, ...tool.agentPaths];
		for (const sp of allPaths) {
			for (const item of scanPath(sp, tool.id, namingMode)) {
				addItem(item, tool.id);
			}
		}
	}

	for (const projectPath of settings.customScanPaths) {
		if (!existsSync(projectPath)) continue;
		for (const item of scanProjectSkills(projectPath, "claude-code")) {
			addItem(item, "claude-code");
		}
	}

	if (settings.projectScanEnabled) {
		for (const { items: projectItems, toolId } of scanProjectRoots(settings)) {
			for (const item of projectItems) {
				addItem(item, toolId);
			}
		}
	}

	return items;
}

export function getInstalledTools(): string[] {
	return TOOL_CONFIGS.filter((t) => t.isInstalled()).map((t) => t.id);
}

function getWatchPathKey(normalizedPath: string): string {
	try {
		return realpathSync(normalizedPath);
	} catch { /* empty */
		return normalizedPath;
	}
}

export function getWatchPaths(settings?: ChopsSettings): string[] {
	const paths: string[] = [];
	const seen = new Set<string>();

	function addWatchPath(dirPath: string): void {
		if (!existsSync(dirPath)) return;
		const normalized = resolve(dirPath);
		const key = getWatchPathKey(normalized);
		if (seen.has(key)) return;
		seen.add(key);
		paths.push(normalized);
	}

	for (const tool of TOOL_CONFIGS) {
		if (!tool.isInstalled()) continue;
		for (const sp of [...tool.paths, ...tool.agentPaths]) {
			addWatchPath(sp.baseDir);
		}
	}
	for (const projectPath of settings?.customScanPaths ?? []) {
		if (!projectPath || !existsSync(projectPath)) continue;
		for (const dir of PROJECT_SKILL_DIRS) {
			addWatchPath(join(projectPath, dir.sub));
		}
	}
	if (settings?.projectScanEnabled) {
		const homeDir = getProjectsHomeDir(settings);
		const SKIP_DIRS = new Set(["node_modules", ".Trash", "Library", "Applications", "Music", "Movies", "Pictures", "Public"]);
		try {
			for (const entry of readdirSync(homeDir, { withFileTypes: true })) {
				if ((!entry.isDirectory() && !entry.isSymbolicLink()) || SKIP_DIRS.has(entry.name)) continue;
				const projectPath = join(homeDir, entry.name);
				for (const dir of PROJECT_SKILL_DIRS) {
					addWatchPath(join(projectPath, dir.sub));
				}
			}
		} catch { /* permission errors */ }
	}
	return paths;
}
