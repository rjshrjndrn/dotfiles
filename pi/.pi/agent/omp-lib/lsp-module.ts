/**
 * lsp: language servers for pi (@ian-pascoe/pi-lsp, npm dep in omp-lib/package.json).
 * After each edit/write, new diagnostics go into the tool result. Adds lsp_* tools.
 * Servers come from the "lsp" key in settings.json; install them with mise.
 */
// The package has no "main"/"exports" (pi loads it via its "pi" field), so import the file.
export { default as lspModule } from "@ian-pascoe/pi-lsp/src/index.ts";
