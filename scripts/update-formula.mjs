#!/usr/bin/env node
// Regenerate Formula/helmwart.rb from what the public npm registry serves.
//
// The formula installs the npm platform tarballs (@helmwart/cli-<platform>),
// so every input here is public: registry metadata, the tarballs, and the
// manifest and checksum files inside them. Nothing comes from the private
// main repository.
//
// Usage:
//   node scripts/update-formula.mjs                 # use npm's `latest` tag
//   node scripts/update-formula.mjs --version 0.5.13
//   node scripts/update-formula.mjs --formula path/to/helmwart.rb
//
// Behaviour:
//   - formula already at the target version  -> no change, exit 0
//   - target older than the formula           -> no change, warning, exit 0
//   - any tarball, checksum or manifest check fails -> exit 1, formula untouched
//
// When run inside GitHub Actions it writes `changed` and `version` to
// $GITHUB_OUTPUT.
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REGISTRY = 'https://registry.npmjs.org';
const LAUNCHER = 'helmwart';
const PLATFORMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64'];
const MACOS = ['darwin-arm64', 'darwin-x64'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const formulaPath = arg('--formula') ?? join(root, 'Formula', 'helmwart.rb');

function fail(msg) {
  console.error(`::error::${msg}`);
  process.exit(1);
}

function output(values) {
  if (!process.env.GITHUB_OUTPUT) return;
  for (const [k, v] of Object.entries(values)) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`);
}

/** Plain X.Y.Z only. Prereleases never go to the tap. */
function parse(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v ?? '');
  if (!m) return null;
  return m.slice(1).map(Number);
}

function compare(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

async function getJson(url) {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) fail(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

async function getBytes(url) {
  const res = await fetch(url);
  if (!res.ok) fail(`GET ${url} -> HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const sha = (algo, buf, enc = 'hex') => createHash(algo).update(buf).digest(enc);

// ---------------------------------------------------------------- versions

if (!existsSync(formulaPath)) fail(`no formula at ${formulaPath}`);
// The version is read from the url lines; Homebrew derives it from them too,
// so the formula carries no separate `version` line. All four must agree.
const found = [...readFileSync(formulaPath, 'utf8').matchAll(/url "[^"]*\/cli-[a-z0-9-]+-(\d+\.\d+\.\d+)\.tgz"/g)].map((m) => m[1]);
const current = found[0];
if (found.length !== PLATFORMS.length || found.some((v) => v !== current) || !parse(current)) {
  fail(`cannot read one X.Y.Z version from the ${PLATFORMS.length} url lines in ${formulaPath} (found ${found.join(', ') || 'none'})`);
}

let target = arg('--version');
if (!target) {
  const meta = await getJson(`${REGISTRY}/${LAUNCHER}`);
  target = meta['dist-tags']?.latest;
}
if (!parse(target)) fail(`target version "${target}" is not a plain X.Y.Z release`);

console.log(`formula: ${current}   npm: ${target}`);

const order = compare(target, current);
if (order === 0) {
  console.log('Formula is up to date. Nothing to do.');
  output({ changed: 'false', version: current });
  process.exit(0);
}
if (order < 0) {
  console.log(`::warning::npm reports ${target}, older than the formula's ${current}. Refusing to downgrade.`);
  output({ changed: 'false', version: current });
  process.exit(0);
}

// ---------------------------------------------------------------- launcher

// The launcher must exist at this version and pin every platform package to it.
const launcher = await getJson(`${REGISTRY}/${LAUNCHER}/${target}`);
for (const p of PLATFORMS) {
  const dep = launcher.optionalDependencies?.[`@helmwart/cli-${p}`];
  if (dep !== target) fail(`${LAUNCHER}@${target} pins @helmwart/cli-${p} to ${dep ?? 'nothing'}, expected ${target}`);
}

// ---------------------------------------------------------------- platforms

const work = mkdtempSync(join(tmpdir(), 'helmwart-formula-'));
const shas = {};
try {
  for (const p of PLATFORMS) {
    const name = `@helmwart/cli-${p}`;
    const expectedUrl = `${REGISTRY}/${name}/-/cli-${p}-${target}.tgz`;
    const meta = await getJson(`${REGISTRY}/${name}/${target}`);
    const { tarball, integrity } = meta.dist ?? {};
    if (tarball !== expectedUrl) fail(`${name}@${target}: tarball URL is ${tarball}, expected ${expectedUrl}`);
    if (!integrity?.startsWith('sha512-')) fail(`${name}@${target}: registry gives no sha512 integrity`);

    const bytes = await getBytes(tarball);
    // The download must be the bytes npm recorded at publish time.
    if (`sha512-${sha('sha512', bytes, 'base64')}` !== integrity) fail(`${name}@${target}: download does not match registry integrity`);

    // Unpack and check the binary inside against the release's own evidence.
    const dir = join(work, p);
    const tgz = join(work, `${p}.tgz`);
    writeFileSync(tgz, bytes);
    execFileSync('mkdir', ['-p', dir]);
    execFileSync('tar', ['-xzf', tgz, '-C', dir]);
    const pkg = join(dir, 'package');
    const pj = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
    if (pj.version !== target) fail(`${name}: package.json says ${pj.version}, expected ${target}`);
    if (pj.helmwartReleaseMode !== 'production') fail(`${name}@${target}: not a production release (${pj.helmwartReleaseMode})`);

    const file = `helmwart-${p}`;
    const binPath = join(pkg, 'bin', file);
    if (!existsSync(binPath)) fail(`${name}@${target}: bin/${file} missing from tarball`);
    const binSha = sha('sha256', readFileSync(binPath));

    const sidecar = join(pkg, 'bin', `${file}.sha256`);
    if (!existsSync(sidecar)) fail(`${name}@${target}: bin/${file}.sha256 missing from tarball`);
    if (readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0] !== binSha) fail(`${name}@${target}: binary does not match its .sha256 file`);

    const manifest = JSON.parse(readFileSync(join(pkg, 'manifest.json'), 'utf8'));
    if (manifest.version !== target) fail(`${name}: manifest.json says ${manifest.version}, expected ${target}`);
    const entry = manifest.binaries?.find((b) => b.platform === p);
    if (!entry || entry.sha256 !== binSha) fail(`${name}@${target}: binary does not match manifest.json`);
    if (MACOS.includes(p) && !(entry.signed === true && entry.notarised === true)) {
      fail(`${name}@${target}: manifest does not record the macOS binary as signed and notarised`);
    }

    shas[p] = sha('sha256', bytes);
    console.log(`  ${p.padEnd(13)} ${shas[p]}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ---------------------------------------------------------------- formula

const url = (p) => `${REGISTRY}/@helmwart/cli-${p}/-/cli-${p}-${target}.tgz`;
const block = (p) => `      url "${url(p)}"
      sha256 "${shas[p]}"`;

const formula = `# GENERATED by scripts/update-formula.mjs. Do not edit by hand.
#
# A workflow in this repository (.github/workflows/update-formula.yml) checks
# npm for a new helmwart release and rewrites this file. The url and SHA-256
# values are taken from the tarballs npm serves, after the binary inside each
# one is checked against the release's own manifest and checksum files.
#
# The formula installs the npm platform tarball for the running machine, the
# same bytes \`npm i -g helmwart\` installs. The macOS binaries are signed with
# a Developer ID and notarised by Apple. They are not stapled, because a bare
# executable has nowhere to hold a ticket; Gatekeeper fetches it from Apple.
class Helmwart < Formula
  desc "Design-time threat modeling for agentic-AI systems, in your CI"
  homepage "https://helmwart.com/cli/"
  license :cannot_represent # proprietary, free to use — see LICENSE

  on_macos do
    on_arm do
${block('darwin-arm64')}
    end
    on_intel do
${block('darwin-x64')}
    end
  end

  on_linux do
    on_arm do
${block('linux-arm64')}
    end
    on_intel do
${block('linux-x64')}
    end
  end

  # No \`depends_on "node"\`: these are self-contained binaries.

  def install
    # The tarball's bin/ holds the binary plus .sha256 and .sigstore.json
    # evidence files. The binary is the only entry with no extension.
    binaries = Dir["bin/helmwart-*"].select { |f| File.extname(f).empty? }
    raise "expected one helmwart binary, found #{binaries.inspect}" unless binaries.one?

    bin.install binaries.first => "helmwart"
  end

  test do
    # --version only: every command that does real work needs an account.
    assert_match version.to_s, shell_output("#{bin}/helmwart --version")
  end
end
`;

writeFileSync(formulaPath, formula);
console.log(`Updated ${formulaPath}: ${current} -> ${target}`);
output({ changed: 'true', version: target });
