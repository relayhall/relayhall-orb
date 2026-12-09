#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { validateDesignBundle } from '../src/design/validatorCore.js';

const PROTECTED_IDS = new Set(['relayhall', 'classic']);

export function validateDesignFolder(folderPath) {
  const abs = path.resolve(folderPath);
  const specPath = path.join(abs, 'design.json');
  const markPath = path.join(abs, 'mark.svg');
  if (!fs.existsSync(specPath)) throw new Error(`Missing design.json in ${abs}`);
  if (!fs.existsSync(markPath)) throw new Error(`Missing mark.svg in ${abs}`);
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const svgText = fs.readFileSync(markPath, 'utf8');
  return validateDesignBundle(spec, svgText);
}

export function designAdd(folderPath, repoRoot = process.cwd()) {
  const validated = validateDesignFolder(folderPath);
  const designsRoot = path.join(repoRoot, 'designs');
  const destDir = path.join(designsRoot, validated.id);
  const absSource = path.resolve(folderPath);
  if (absSource !== destDir) {
    fs.mkdirSync(destDir, { recursive: true });
    for (const file of ['design.json', 'mark.svg', 'LICENSE']) {
      const srcFile = path.join(absSource, file);
      if (fs.existsSync(srcFile)) {
        fs.copyFileSync(srcFile, path.join(destDir, file));
      }
    }
  }
  const manifestPath = path.join(repoRoot, 'plugin.json');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const trailingNewline = raw.endsWith('\n') ? '\n' : '';
  const manifest = JSON.parse(raw);
  const designSetting = manifest.ui?.settings_schema?.find((s) => s.key === 'design');
  if (!designSetting || !Array.isArray(designSetting.options)) {
    throw new Error('plugin.json missing ui.settings_schema design enum');
  }
  const existingIdx = designSetting.options.findIndex((o) => o.value === validated.id);
  const entry = { value: validated.id, label: validated.label };
  if (existingIdx >= 0) designSetting.options[existingIdx] = entry;
  else designSetting.options.push(entry);

  const tmpPath = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2) + trailingNewline, 'utf8');
  fs.renameSync(tmpPath, manifestPath);
  return validated;
}

export function designRemove(id, repoRoot = process.cwd()) {
  if (PROTECTED_IDS.has(id)) {
    throw new Error(`Cannot remove built-in design "${id}"`);
  }
  const manifestPath = path.join(repoRoot, 'plugin.json');
  const raw = fs.readFileSync(manifestPath, 'utf8');
  const trailingNewline = raw.endsWith('\n') ? '\n' : '';
  const manifest = JSON.parse(raw);
  const designSetting = manifest.ui?.settings_schema?.find((s) => s.key === 'design');
  if (!designSetting || !Array.isArray(designSetting.options)) {
    throw new Error('plugin.json missing ui.settings_schema design enum');
  }
  const before = designSetting.options.length;
  designSetting.options = designSetting.options.filter((o) => o.value !== id);
  if (designSetting.options.length === before) {
    throw new Error(`Design "${id}" is not registered in plugin.json`);
  }
  const tmpPath = `${manifestPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(manifest, null, 2) + trailingNewline, 'utf8');
  fs.renameSync(tmpPath, manifestPath);

  const destDir = path.join(repoRoot, 'designs', id);
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , cmd, sub, arg] = process.argv;
  if (cmd !== 'design' || !sub) {
    console.error('Usage: relayhall-orb design <validate|add|remove> <folder-or-id>');
    process.exit(2);
  }
  try {
    if (sub === 'validate') {
      const res = validateDesignFolder(arg);
      console.log(`OK ${res.id} (${res.label}) coverage=${(res.coverage * 100).toFixed(1)}%`);
    } else if (sub === 'add') {
      const res = designAdd(arg);
      console.log(`Added design ${res.id} (${res.label})`);
    } else if (sub === 'remove') {
      designRemove(arg);
      console.log(`Removed design ${arg}`);
    } else {
      console.error(`Unknown subcommand: ${sub}`);
      process.exit(2);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
}
