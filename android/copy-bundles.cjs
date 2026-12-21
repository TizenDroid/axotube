// Invoked after `npm run build`. Stages Android-only tree-shaken fallback bundles
// (no Tizen or webOS platform modules) into android/app/src/main/assets/bundles/.
// Supports --platform=<android|all> (default: android).
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const target = path.join(__dirname, 'app', 'src', 'main', 'assets', 'bundles');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) {
  throw new Error('Invalid source version in package.json');
}

function parsePlatformArg(argv, defaultPlatform) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.indexOf('--platform=') === 0) return arg.slice('--platform='.length).trim();
    if (arg === '--platform' && argv[i + 1]) return String(argv[i + 1]).trim();
  }
  return defaultPlatform;
}

const targetPlatform = parsePlatformArg(process.argv.slice(2), 'android');
let modsOutDir = path.join(root, 'dist');
if (targetPlatform !== 'all') {
  modsOutDir = path.join(root, 'dist', 'platforms', targetPlatform);
  // CI uploads the bundles built by build-and-test and sets this flag so the
  // installers job only re-stages them instead of rebuilding mods.
  const prebuilt = fs.existsSync(path.join(modsOutDir, 'userScript.legacy.js'));
  if (!(prebuilt && process.env.AXOTUBE_SKIP_MODS_BUILD === '1')) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    execFileSync(npmCmd, ['run', 'build', '--prefix', 'mods'], {
      cwd: root,
      stdio: 'inherit',
      env: Object.assign({}, process.env, {
        AXOTUBE_PLATFORM: targetPlatform,
        AXOTUBE_OUT_DIR: modsOutDir,
      }),
      // Node 20+ refuses to launch .cmd files without a shell on Windows.
      shell: process.platform === 'win32',
    });
  }
}

const scripts = [
  ['early.js', 'early.js'],
  ['userScript.js', 'userScript.legacy.js'],
  ['userScript.legacy.js', 'userScript.legacy.js'],
  ['userScript.modern.js', 'userScript.modern.js'],
];
const sources = scripts.map(([name, srcName]) => {
  const bytes = fs.readFileSync(path.join(modsOutDir, srcName));
  if (bytes.length < 1000 || bytes.length > 5 * 1024 * 1024 || !bytes.toString('utf8').includes('AxoTube')) {
    throw new Error('Built bundle missing/invalid: ' + name + '. Run npm run build first.');
  }
  return [name, bytes];
});
fs.mkdirSync(target, { recursive: true });
for (const [name, bytes] of sources) fs.writeFileSync(path.join(target, name), bytes);
fs.writeFileSync(
  path.join(target, 'version.json'),
  JSON.stringify({ version: manifest.version, platform: targetPlatform }) + '\n',
);
// The 8090 control server on Android needs the same schema the browser uses and
// the same phone web page the WGT serves.
fs.copyFileSync(path.join(root, 'config-schema.json'), path.join(target, 'config-schema.json'));
const { webConfigPage } = require(path.join(root, 'service', 'webConfigPage.js'));
if (typeof webConfigPage !== 'string' || !webConfigPage.includes('<html')) {
  throw new Error('service/webConfigPage.js did not export the phone page');
}
fs.writeFileSync(path.join(target, 'webConfigPage.html'), webConfigPage);
const acorn = require(path.join(root, 'scripts', 'lib', 'load-acorn.cjs'))({ optional: true });
if (!acorn) console.warn('acorn is not installed; skipping the ES5 chunk parse (the build job verifies it).');
const chunksSrcDir = path.join(modsOutDir, 'chunks');
const chunksTargetDir = path.join(__dirname, 'app', 'src', 'main', 'assets', 'chunks');
const requiredChunks = ['settings.js', 'subtitles.js', 'modals.js', 'audio-mode.js', 'watch.js', 'no-translation.js', 'live-chat.js', 'gif-comments.js'];
const optionalChunks = [];
fs.rmSync(chunksTargetDir, { recursive: true, force: true });
fs.mkdirSync(chunksTargetDir, { recursive: true });
for (const chunkName of requiredChunks) {
  const srcFile = path.join(chunksSrcDir, chunkName);
  if (!fs.existsSync(srcFile)) {
    throw new Error('Built chunk missing: ' + path.relative(root, srcFile));
  }
  const chunkText = fs.readFileSync(srcFile, 'utf8');
  if (acorn) acorn.parse(chunkText, { ecmaVersion: 5 });
  fs.writeFileSync(path.join(chunksTargetDir, chunkName), chunkText, 'utf8');
}
for (const chunkName of optionalChunks) {
  const srcFile = path.join(chunksSrcDir, chunkName);
  if (!fs.existsSync(srcFile)) continue;
  const chunkText = fs.readFileSync(srcFile, 'utf8');
  if (acorn) acorn.parse(chunkText, { ecmaVersion: 5 });
  fs.writeFileSync(path.join(chunksTargetDir, chunkName), chunkText, 'utf8');
}
console.log(
  'Packaged Android (' + targetPlatform + ') fallback scripts, schema and phone page, version ' + manifest.version,
);
