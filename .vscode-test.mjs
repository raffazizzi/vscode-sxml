import { defineConfig } from '@vscode/test-cli';

export default defineConfig({
	files: 'out/test/**/*.test.js',
	// Its settings add a language to sxml.languagesToCheck.
	workspaceFolder: 'src/test/fixtures',
});
