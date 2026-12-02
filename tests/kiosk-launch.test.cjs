const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
test('kiosk and recruiter launch separately', () => {
  const kiosk = JSON.parse(read('kiosk.webmanifest'));
  const app = JSON.parse(read('manifest.webmanifest'));
  assert.equal(kiosk.start_url, './display.html');
  assert.equal(app.start_url, './index.html');
  assert.notEqual(kiosk.id, app.id);
  assert.match(read('display.html'), /href="\.\/kiosk\.webmanifest"/);
  assert.match(read('index.html'), /href="\.\/manifest\.webmanifest"/);
  assert.match(read('service-worker.js'), /'kiosk\.webmanifest'/);
});
test('anonymous kiosk session redirects before recruiter subscriptions', () => {
  const source = read('index.html');
  assert.match(source, /if\(user\?\.isAnonymous\)\{window\.location\.replace\('\.\/display\.html'\);return;\}if\(user\)\{showScreen\('list'\);subscribeApplicants\(\)/);
});
