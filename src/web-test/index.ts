// Entry point for the web extension tests, run in a browser by @vscode/test-web
// (see the "test-web" script in package.json). Bundled by webpack into dist/web/test.js.
// eslint-disable-next-line @typescript-eslint/no-var-requires
require("mocha/mocha");

export function run(): Promise<void> {
  return new Promise((resolve, reject) => {
    mocha.setup({ ui: "tdd", reporter: undefined, timeout: 60000 });

    require("./web.test");

    try {
      mocha.run((failures) => {
        if (failures > 0) {
          reject(new Error(`${failures} web tests failed.`));
        } else {
          resolve();
        }
      });
    } catch (err) {
      console.error(err);
      reject(err);
    }
  });
}
