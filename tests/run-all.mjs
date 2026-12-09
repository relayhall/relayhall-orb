import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

fs.rmSync('.test-build', { recursive: true, force: true });
fs.mkdirSync('.test-build', { recursive: true });

// Compile pure TS core/bridge/nebula controller files into .test-build via Vite's esbuild
const tsFiles = [
  'src/core/orbState.ts',
  'src/core/orbBranding.ts',
  'src/core/bridgeClient.ts',
  'src/nebula/morphController.ts',
  'src/route.ts',
];

const esbuild = await import('esbuild');
await esbuild.build({
  entryPoints: tsFiles,
  outdir: '.test-build',
  outbase: 'src',
  format: 'esm',
  platform: 'node',
  target: 'node20',
  bundle: false,
});

fs.mkdirSync('.test-build/design', { recursive: true });
fs.copyFileSync('src/design/validatorCore.js', '.test-build/design/validatorCore.js');

const run = (cmd, args) => {
  execFileSync(cmd, args, { stdio: 'inherit' });
};

run('node', ['--test', 'tests/orbState.test.mjs', 'tests/morph.test.mjs', 'tests/validator.test.mjs', 'tests/contrast.test.mjs', 'tests/bridge.test.mjs']);
run('node', ['classic-tests/run.cjs']);
run('node', ['tests/chromium-bench.mjs']);
