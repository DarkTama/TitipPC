// The product is TitipPC. The old name may only appear where this file says why: to move a 2.x install over, to
// credit the original authors, or in dated documents. PENDING lists what later rebrand packages still have to change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const OLD = /parental.?control/i;

// Allowed for good. `line` narrows an entry to matching lines; without it the whole file (or folder) is allowed.
const ALLOWED = [
  { path: 'src/TitipPC.Core/LegacyNames.cs', reason: 'the names of the 2.x install, for the migration' },
  { path: 'tests/TitipPC.Tests/Phase3/ActivityNameChecks.cs', reason: 'usage rows recorded by a 2.x install stay hidden' },
  { path: 'tests/TitipPC.Tests/Phase5/R7DashboardChecks.cs', reason: 'usage rows recorded by a 2.x install stay hidden' },
  { path: 'tests/web/oldname-guard.test.mjs', reason: 'this guard' },
  { path: 'installer/TitipPC.iss', line: /#define Old\w+ /, reason: 'the 2.x install, which the installer moves over and removes' },
  { path: 'tests/installer/migration-test.ps1', reason: 'installs 2.1.0 and checks the move from it' },
  { path: 'LICENSE', reason: 'copyright notice' },
  { path: 'README.md', line: /(ituzlukov|robertpin)\/WindowsParentalControl/, reason: 'credits to the original project and the fork' },
  { path: 'src/TitipPC.Core/Models/BonusGrant.cs', line: /ituzlukov\/WindowsParentalControl/, reason: 'attribution of ported code' },
  { path: 'src/TitipPC.Core/TimeInput.cs', line: /ituzlukov\/WindowsParentalControl/, reason: 'attribution of ported code' },
  { path: 'CLAUDE.md', line: /installed ParentalControl service/, reason: 'the 2.x service installed on the development PC must not be touched' },
  { path: '.claude/settings.local.json', reason: "the original author's local editor permissions, not part of the product" },
  { path: 'docs/superpowers/', reason: 'dated plans and specs' },
  { path: 'docs/adr/', reason: 'dated decisions' },
  { path: 'docs/ui-audit-', reason: 'dated audit' },
];

// PENDING: still to be changed. Each number is the count of lines with the old name; lower it or delete the entry
// with the change that removes them. This list ends empty.
const PENDING = {
  // P3: visible product strings and brand, with the checks that assert them
  'src/Shared/Strings.en.xaml': 8,
  'src/Shared/Strings.id.xaml': 8,
  'src/TitipPC.Admin/ViewModels/TotpViewModel.cs': 1,
  'src/TitipPC.Core/Platform/PopupText.cs': 1,
  'src/TitipPC.Core/Services/TelegramBotService.cs': 1,
  'src/TitipPC.Service/Links/LinkEnforcement.cs': 1,
  'src/TitipPC.Service/SessionTracker.cs': 4,
  'src/TitipPC.Service/UsageMonitorWorker.cs': 2,
  'src/TitipPC.Service/Web/WebServerHost.cs': 3,
  'src/TitipPC.Service/wwwroot/admin/index.html': 1,
  'src/TitipPC.Service/wwwroot/admin/login.html': 1,
  'src/TitipPC.Service/wwwroot/i18n/en.json': 6,
  'src/TitipPC.Service/wwwroot/i18n/id.json': 6,
  'src/TitipPC.Service/wwwroot/js/request.js': 1,
  'src/TitipPC.Service/wwwroot/request/index.html': 1,
  'server/internal/auth/auth.go': 1,
  'server/internal/auth/auth_test.go': 1,
  'server/cmd/e2eclient/main.go': 1,
  'server/internal/chat/ui/assets/js/brand.js': 1,
  'server/internal/chat/ui/assets/manifest.webmanifest': 1,
  'tests/TitipPC.Tests/Phase2c/MessageChecks.cs': 1,
  // P5: documents and templates (README credits are allowed above and not counted here)
  'README.md': 5,
  'GLOSSARY.md': 1,
  'server/deploy/README.md': 7,
  '.github/ISSUE_TEMPLATE/bug_report.yml': 3,
  '.github/ISSUE_TEMPLATE/config.yml': 2,
  '.github/ISSUE_TEMPLATE/feature_request.yml': 2,
};

const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const covers = (entry, file) => (entry.path.endsWith('/') || entry.path.endsWith('-') ? file.startsWith(entry.path) : file === entry.path);

/** Lines with the old name that no ALLOWED entry covers, per file. */
function findings() {
  const found = new Map();
  for (const file of tracked) {
    if (!fs.existsSync(file)) continue;
    const entries = ALLOWED.filter((e) => covers(e, file));
    if (entries.some((e) => !e.line)) continue;
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('\0')) continue; // binary
    const lines = text.split('\n').filter((l) => OLD.test(l) && !entries.some((e) => e.line.test(l)));
    if (lines.length) found.set(file, lines);
  }
  return found;
}

test('the old product name appears only where it is allowed or still pending', () => {
  const found = findings();
  const problems = [];
  for (const [file, lines] of found) {
    if (!(file in PENDING)) problems.push(`${file}:\n  ${lines.map((l) => l.trim()).join('\n  ')}`);
  }
  for (const [file, count] of Object.entries(PENDING)) {
    const now = found.get(file)?.length ?? 0;
    if (now !== count) problems.push(`${file}: PENDING says ${count} line(s), found ${now}. Update the PENDING list.`);
  }
  assert.equal(problems.length, 0, problems.join('\n'));
});

test('no tracked path carries the old name', () => {
  const bad = tracked.filter((f) => OLD.test(f) && !ALLOWED.some((e) => !e.line && covers(e, f)));
  assert.deepEqual(bad, []);
});
