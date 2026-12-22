// Credential-leak scan for AI-related files. Fails CI/local runs if a
// credential-shaped string appears in the gateway, settings UI, or docs.
// The public Firebase web config in firebase-config.js is out of scope
// (it is not a secret and is governed by security rules).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = [
  'ai-settings.js',
  'boudreaux-gateway.js',
  'boudreaux-core.js',
  'boudreaux-review.js',
  'functions/lib/tracker-context.js',
  'functions/lib/lead-card-vision.js',
  'functions/lib/vision-jpeg.js',
  'scanner/vision.js',
  'scanner/diagnostics.js',
  'functions/lib/boudreaux-demo.js',
  'functions/lib/compatible-chat.js',
  'functions/lib/live-profile.js',
  'functions/lib/freeform-chat.js',
  'functions/index.js',
  'functions/lib/gateway.js',
  'functions/lib/aggregate-metrics.js',
  'functions/lib/store.js',
  'functions/.env.example',
  'docs/genai-mil-ai.md',
];
const patterns = [
  [/AIza[0-9A-Za-z_-]{20,}/, 'Google API key literal'],
  [/sk-[0-9A-Za-z]{20,}/, 'commercial API key literal'],
  [/GENAI_MIL_API_KEY\s*=\s*['"][^'"]{8,}['"]/, 'hardcoded GenAI.mil key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key block'],
  [/localStorage|sessionStorage/, 'browser storage use in AI code'],
];
let failed = false;
for (const file of files) {
  const path = join(root, file);
  if (!existsSync(path)) continue;
  const text = readFileSync(path, 'utf8');
  for (const [pattern, label] of patterns) {
    // Docs may mention storage prohibitions in prose; only code is scanned
    // for the storage pattern.
    if (label.startsWith('browser storage') && file.endsWith('.md')) continue;
    if (pattern.test(text)) {
      console.error(`FAIL ${file}: ${label}`);
      failed = true;
    }
  }
}
if (failed) process.exit(1);
console.log('AI credential scan OK');
