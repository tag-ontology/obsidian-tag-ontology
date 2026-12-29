import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { licenseNotice } from './scripts/notices.mjs';

const CYTOSCAPE_STYLE_BLOCK = `    if (!stylesheetAlreadyExists) {
      var stylesheet = document.createElement('style');
      stylesheet.id = stylesheetId;
      stylesheet.textContent = '.' + className + ' { position: relative; }';
      head.insertBefore(stylesheet, head.children[0]); // first so lowest priority
    }`;

const cspSafeGraphDeps = {
  name: 'csp-safe-graph-deps',
  setup(pluginBuild) {
    pluginBuild.onLoad({ filter: /force-graph[\\/]dist[\\/]force-graph\.mjs$/ }, async args => {
      const src = await readFile(args.path, 'utf8');
      assert.ok(src.includes('styleInject(css_248z);'), 'expected force-graph styleInject call');
      return { contents: src.replace('styleInject(css_248z);', ''), loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /3d-force-graph[\\/]dist[\\/]3d-force-graph\.mjs$/ }, async args => {
      const src = await readFile(args.path, 'utf8');
      assert.ok(src.includes('styleInject(css_248z);'), 'expected 3d-force-graph styleInject call');
      return { contents: src.replace('styleInject(css_248z);', ''), loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /three-render-objects[\\/]dist[\\/]three-render-objects\.mjs$/ }, async args => {
      const src = await readFile(args.path, 'utf8');
      assert.ok(src.includes('styleInject(css_248z);'), 'expected three-render-objects styleInject call');
      return { contents: src.replace('styleInject(css_248z);', ''), loader: 'js' };
    });
    pluginBuild.onLoad({ filter: /cytoscape[\\/]dist[\\/]cytoscape\.esm\.mjs$/ }, async args => {
      const src = await readFile(args.path, 'utf8');
      assert.ok(src.includes(CYTOSCAPE_STYLE_BLOCK), 'expected cytoscape stylesheet injection block');
      return { contents: src.replace(CYTOSCAPE_STYLE_BLOCK, ''), loader: 'js' };
    });
  },
};

const result = await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  external: ['obsidian'],
  // three-render-objects imports the WebGPU renderer, three-forcegraph the ngraph engine, and force-graph float-tooltip,
  // none of which are used at runtime (see the stubs).
  alias: {
    'three/webgpu': './src/webgpu-stub.ts',
    'ngraph.forcelayout': './src/ngraph-stub.ts',
    'float-tooltip': './src/noop-tooltip.ts',
  },
  plugins: [cspSafeGraphDeps],
  format: 'cjs',
  target: 'es2021',
  charset: 'utf8',
  outfile: 'main.js',
  sourcemap: false,
  minify: true,
  metafile: true,
  // The bundled packages' licence notices, which minifying would otherwise drop.
  banner: { js: licenseNotice(fileURLToPath(new URL('.', import.meta.url))) },
});
const external = Object.values(result.metafile.outputs).flatMap(output => output.imports.filter(item => item.external).map(item => item.path));
assert.deepEqual([...new Set(external)].sort(), ['obsidian'], 'The plugin must require only obsidian at runtime.');
const bundle = readFileSync('main.js', 'utf8');
assert.doesNotMatch(bundle, /createElement\(["']style["']\)/, 'main.js must not inject <style> elements at runtime.');
assert.doesNotMatch(bundle, /\bnew Function\b/, 'main.js must not use new Function.');
