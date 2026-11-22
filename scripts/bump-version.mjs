import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const targetVersion = process.argv[2] || '2.11.0';
if (!/^\d+\.\d+\.\d+$/.test(targetVersion)) {
  console.error(`❌ 無效的版本號格式: ${targetVersion}`);
  process.exit(1);
}

const jsonFiles = [
  path.join(rootDir, 'extension', 'package.json'),
  path.join(rootDir, 'extension', 'src', 'manifest.json'),
  path.join(rootDir, 'server', 'package.json')
];

for (const file of jsonFiles) {
  if (!fs.existsSync(file)) continue;
  const raw = fs.readFileSync(file, 'utf-8');
  const updated = raw.replace(/"version":\s*"\d+\.\d+\.\d+"/, `"version": "${targetVersion}"`);
  fs.writeFileSync(file, updated, 'utf-8');
}

const textReplacements = [
  {
    file: path.join(rootDir, 'Syncine_System_Specification.md'),
    regex: /# Syncine \(同映\) - 跨平台網頁影片同步播放系統完整開發規格書 \(v\d+\.\d+\.\d+\)/,
    replacement: `# Syncine (同映) - 跨平台網頁影片同步播放系統完整開發規格書 (v${targetVersion})`
  },
  {
    file: path.join(rootDir, 'README.md'),
    regex: /Syncine_System_Specification\.md # 系統完整開發規格書 \(v\d+\.\d+\.\d+\)/,
    replacement: `Syncine_System_Specification.md # 系統完整開發規格書 (v${targetVersion})`
  },
  {
    file: path.join(rootDir, 'extension', 'test_headless_user_personas.mjs'),
    regex: /innerText\.includes\('v\d+\.\d+\.\d+'\)/g,
    replacement: `innerText.includes('v${targetVersion}')`
  }
];

for (const item of textReplacements) {
  if (!fs.existsSync(item.file)) continue;
  const raw = fs.readFileSync(item.file, 'utf-8');
  const updated = raw.replace(item.regex, item.replacement);
  fs.writeFileSync(item.file, updated, 'utf-8');
}

console.log(`✅ 已將全專案版本號同步更新至 v${targetVersion}`);
