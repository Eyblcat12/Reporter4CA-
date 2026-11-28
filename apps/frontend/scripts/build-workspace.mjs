import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'package.json'));
const dependencyRoot =
  process.env.WORKSPACE_DEPENDENCY_ROOT ||
  path.dirname(require.resolve('react/package.json')).replace(/[\\/]react$/, '');
const output = path.resolve(root, process.env.WORKSPACE_OUT_DIR || 'workspace-dist');
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const sourcePaths = [
  'workspace.html',
  'package.json',
  'package-lock.json',
  'vite.workspace.config.js',
  'scripts/build-workspace.mjs',
  ...[
    'main.jsx',
    'Workspace.jsx',
    'workspace.css',
    'protocol.js',
    'controller.js',
    'subject-protocol.js',
    'SubjectPanel.jsx',
    'evidence-protocol.js',
    'EvidencePanel.jsx',
    'manual-protocol.js',
    'ManualEvidencePanel.jsx',
    'draft-protocol.js',
    'DraftPanel.jsx',
    'review-action-protocol.js',
    'ReviewActions.jsx',
    'offline-vt-protocol.js',
    'OfflineVtPanel.jsx',
    'draft-authoring-protocol.js',
    'ManualDraftPanel.jsx',
    'report-protocol.js',
    'ApprovedAnalysisPanel.jsx',
    'report-context-protocol.js',
    'ReportContextPanel.jsx',
    'report-association-protocol.js',
    'ReportAssociationPanel.jsx',
    'report-binding-protocol.js',
    'ReportBindingPanel.jsx',
    'report-candidate-protocol.js',
    'ReportCandidatePanel.jsx',
    'report-export-protocol.js',
    'report-export-admission-protocol.js',
    'ReportExportPanel.jsx',
  ].map((name) => `src/features/case-workspace/${name}`),
].sort();
const inventory = async (base, names) =>
  Promise.all(
    names.map(async (name) => {
      const value = await fs.readFile(path.join(base, name));
      return { path: name, size_bytes: value.length, sha256: sha256(value) };
    }),
  );
async function exists(target) {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
async function walk(base, prefix = '') {
  const result = [];
  for (const entry of await fs.readdir(path.join(base, prefix), { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Links are forbidden in workspace output.');
    if (entry.isDirectory()) result.push(...(await walk(base, name)));
    else if (entry.isFile()) result.push(name);
    else throw new Error('Only ordinary output files are accepted.');
  }
  return result.sort();
}
export async function compileWorkspace() {
  // Never erase an existing directory, including a caller-specified path.
  if ((await exists(output)) || (await exists(`${output}.observation.json`)))
    throw new Error('Choose a fresh WORKSPACE_OUT_DIR; output or observation already exists.');
  const sources = await inventory(root, sourcePaths);
  const versions = {};
  for (const name of ['react', 'react-dom', 'vite'])
    versions[name] = JSON.parse(
      await fs.readFile(path.join(dependencyRoot, name, 'package.json'), 'utf8'),
    ).version;
  const result = spawnSync(
    process.execPath,
    [
      path.join(dependencyRoot, 'vite/bin/vite.js'),
      'build',
      '--config',
      path.join(root, 'vite.workspace.config.js'),
    ],
    {
      cwd: root,
      env: { ...process.env, WORKSPACE_DEPENDENCY_ROOT: dependencyRoot, WORKSPACE_OUT_DIR: output },
      stdio: 'inherit',
    },
  );
  if (result.error || result.status !== 0)
    throw result.error || new Error('Workspace production build failed.');
  const definitions = [
    ['workspace.html', 'text/html; charset=utf-8', 65536],
    ['assets/workspace.js', 'text/javascript; charset=utf-8', 1048576],
    ['assets/workspace.css', 'text/css; charset=utf-8', 131072],
  ];
  if (
    JSON.stringify(await walk(output)) !== JSON.stringify(definitions.map(([name]) => name).sort())
  )
    throw new Error('Workspace build must contain exactly the HTML, JS and CSS pair.');
  const files = await inventory(
    output,
    definitions.map(([name]) => name),
  );
  files.forEach((file, index) => {
    if (file.size_bytes < 1 || file.size_bytes > definitions[index][2])
      throw new Error(`Asset budget exceeded: ${file.path}`);
    file.media_type = definitions[index][1];
  });
  const html = await fs.readFile(path.join(output, 'workspace.html'), 'utf8');
  if (
    /<style\b|\sstyle\s*=|\son[a-z]+\s*=/i.test(html) ||
    [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].some(
      (match) => !/\bsrc="\/workspace\/assets\/workspace.js"/.test(match[1]) || match[2].trim(),
    ) ||
    !html.includes('href="/workspace/assets/workspace.css"') ||
    (html.match(/<script\b/gi) || []).length !== 1 ||
    /https?:\/\//i.test(html)
  )
    throw new Error('Workspace HTML must reference only the fixed external same-origin assets.');
  const manifest = JSON.stringify({ contract_version: 'report-workspace-ui-assets-v1', files });
  if (Buffer.byteLength(manifest) > 8192) throw new Error('Manifest exceeds budget.');
  // Observe source after compilation too; do not silently attest a moving tree.
  if (JSON.stringify(sources) !== JSON.stringify(await inventory(root, sourcePaths)))
    throw new Error('Workspace sources changed during compilation.');
  await fs.writeFile(path.join(output, 'manifest.json'), manifest, { flag: 'wx' });
  const observation = {
    contract_version: 'report-workspace-ui-build-observation-v1',
    limitation:
      'Local source/dependency/build observation only; hashes do not establish release provenance or trusted installed custody.',
    node_version: process.version,
    dependencies: versions,
    sources,
    package_lock_sha256: sources.find((entry) => entry.path === 'package-lock.json').sha256,
    artifacts: files,
    manifest_sha256: sha256(manifest),
  };
  await fs.writeFile(`${output}.observation.json`, JSON.stringify(observation, null, 2) + '\n', {
    flag: 'wx',
  });
  console.log(
    `Workspace assets: ${output}\nManifest SHA-256: ${observation.manifest_sha256}\nObservation: ${output}.observation.json`,
  );
  return observation;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  compileWorkspace().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
