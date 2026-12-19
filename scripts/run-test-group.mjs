// Only group modules that run on import and do not modify process-wide state.
const files = process.argv.slice(2);
async function run() {
  for (const file of files) {
    try {
      await import(new URL('../test/' + file, import.meta.url));
    } catch (error) {
      console.error('Failed test:', file);
      throw error;
    }
  }
}
if (files[0].startsWith('browser/')) {
  const { withBrowser } = await import('../test/browser/fox-fixture.mjs');
  await withBrowser(run);
} else {
  await run();
}
