import { readFile, writeFile } from 'node:fs/promises';
import { getClientMessages } from '../i18n.mjs';

const clientPath = new URL('../client.js', import.meta.url);
const source = await readFile(clientPath, 'utf8');
const generated = `  // BEGIN GENERATED LOCALE DICTIONARIES\n  const dictionaries = ${JSON.stringify({
  en: getClientMessages('en'),
  'zh-CN': getClientMessages('zh-CN'),
}, null, 2).replaceAll('\n', '\n  ')};\n  // END GENERATED LOCALE DICTIONARIES`;
const pattern = /  \/\/ BEGIN GENERATED LOCALE DICTIONARIES\n[\s\S]*?\n  \/\/ END GENERATED LOCALE DICTIONARIES/g;
if ([...source.matchAll(pattern)].length !== 1) {
  throw new Error('Expected exactly one generated locale block in client.js');
}
const updated = source.replace(pattern, generated);

if (process.argv.includes('--check')) {
  if (updated !== source) {
    console.error('client.js locale dictionaries are stale; run npm run generate:locales');
    process.exitCode = 1;
  }
} else {
  await writeFile(clientPath, updated);
}
