export const VERSION = "0.8.0";

export const REPO_URL = "https://github.com/xiudongy/featctl";

export const DOCS_URLS = Object.freeze({
  zh: `${REPO_URL}/blob/main/README.zh-CN.md`,
  en: `${REPO_URL}/blob/main/README.md`,
});

export const INSTALL_COMMAND = `uv tool install git+${REPO_URL}.git`;

export const DEFAULT_RUNTIME = "codex";

export const DEFAULT_FORGE = "local";

export const FORGES = Object.freeze(["github", "gitlab", "local"]);

export const COMMANDS = Object.freeze([
  "init",
  "new",
  "preview",
  "check",
  "bundle",
  "ship",
  "learn",
]);

export const RUNTIMES = Object.freeze([
  Object.freeze({ id: "codex", label: "Codex", skillDir: ".codex/prompts/featctl" }),
  Object.freeze({ id: "claude", label: "Claude Code", skillDir: ".claude/commands/featctl" }),
  Object.freeze({ id: "antigravity", label: "Antigravity", skillDir: ".agents/workflows/featctl" }),
]);

export const RUNTIME_BY_ID = Object.freeze(
  Object.fromEntries(RUNTIMES.map((runtime) => [runtime.id, runtime]))
);

export const REQUIREMENTS = Object.freeze({
  python: "3.12+",
  os: Object.freeze(["macOS", "Linux"]),
  license: "MIT",
  runtimeDeps: 0,
  autoMerge: "off",
  checkerDefaultEnforce: false,
});

export const BUDGET_GZIP_BYTES = 80 * 1024;

export function getRuntime(id) {
  if (typeof id !== "string" || !Object.hasOwn(RUNTIME_BY_ID, id)) {
    throw new RangeError(`Unknown runtime: ${String(id)}`);
  }
  return RUNTIME_BY_ID[id];
}

export function initCommand(runtimeId, forge = DEFAULT_FORGE) {
  const runtime = getRuntime(runtimeId);
  if (typeof forge !== "string" || !FORGES.includes(forge)) {
    throw new RangeError(`Unknown forge: ${String(forge)}`);
  }
  return `featctl init --runtime ${runtime.id} --forge ${forge}`;
}
