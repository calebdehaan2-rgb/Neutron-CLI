const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const TOOL_NAMES = ['create_file', 'edit_file', 'delete_file', 'find_file', 'search_web', 'plan_steps', 'shell', 'ask_user'];

const schemas = [
  fn('create_file', 'Create a new UTF-8 file in the selected repository.', { path: str('Path relative to the selected repository.'), content: str('Complete file contents.') }, ['path', 'content']),
  fn('edit_file', 'Replace the complete contents of an existing UTF-8 file in the selected repository.', { path: str('Path relative to the selected repository.'), content: str('Complete replacement file contents.') }, ['path', 'content']),
  fn('delete_file', 'Delete one file in the selected repository after getting user confirmation.', { path: str('Path relative to the selected repository.') }, ['path']),
  fn('find_file', 'Find files by matching the query against filenames, paths, and text content in the selected repository.', { query: str('A filename, path, or text fragment to search for.') }, ['query']),
  fn('search_web', 'Search the web and return a few page titles, URLs, and snippets.', { query: str('A concise web search query.') }, ['query']),
  fn('plan_steps', 'Create or update an ordered project plan.', { steps: { type: 'array', items: { type: 'string' }, description: 'Ordered project steps.' } }, ['steps']),
  fn('shell', 'Run a shell command from the selected repository after user confirmation.', { command: str('Shell command to run.') }, ['command']),
  fn('ask_user', 'Ask the user a question in the terminal and wait for the answer.', { question: str('A focused question for the user.') }, ['question']),
];

function str(description) { return { type: 'string', description }; }
function fn(name, description, properties, required) {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } };
}

function definitions(enabled) { return schemas.filter((schema) => enabled.has(schema.function.name)); }

async function safePath(repo, requestedPath, { createParents = false } = {}) {
  if (typeof requestedPath !== 'string' || !requestedPath.trim()) throw new Error('A file path is required.');
  const root = await fs.realpath(repo);
  if (path.isAbsolute(requestedPath)) throw new Error('Use a path relative to the selected repository, such as index.html. The repository path is supplied automatically.');
  const target = path.resolve(root, requestedPath);
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error('File paths must stay inside the selected repository.');
  const parts = relative.split(path.sep);
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink()) throw new Error('Symbolic links are not allowed in tool paths.');
      if (index < parts.length - 1 && !stat.isDirectory()) throw new Error('A parent path component is not a directory.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (createParents && index < parts.length - 1) await fs.mkdir(current);
      else if (index < parts.length - 1) throw new Error('Parent directory does not exist.');
    }
  }
  return target;
}

async function createFile(repo, args) {
  if (typeof args.content !== 'string') throw new Error('File content must be text.');
  if (Buffer.byteLength(args.content) > MAX_FILE_BYTES) throw new Error('File is over the 2 MiB limit.');
  const target = await safePath(repo, args.path, { createParents: true });
  await fs.writeFile(target, args.content, { encoding: 'utf8', flag: 'wx' });
  return `Created ${path.relative(repo, target)} (${Buffer.byteLength(args.content)} bytes).`;
}

async function editFile(repo, args) {
  if (typeof args.content !== 'string') throw new Error('File content must be text.');
  if (Buffer.byteLength(args.content) > MAX_FILE_BYTES) throw new Error('File is over the 2 MiB limit.');
  const target = await safePath(repo, args.path);
  let stat;
  try { stat = await fs.stat(target); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`File does not exist: ${path.relative(repo, target)}. Use create_file to make a new file.`);
    throw error;
  }
  if (!stat.isFile()) throw new Error('Only regular files can be edited.');
  await fs.writeFile(target, args.content, 'utf8');
  return `Updated ${path.relative(repo, target)} (${Buffer.byteLength(args.content)} bytes).`;
}

async function deleteFile(repo, args, ask) {
  const target = await safePath(repo, args.path);
  const stat = await fs.lstat(target);
  if (!stat.isFile()) throw new Error('Only regular files can be deleted.');
  if ((await ask(`Delete ${path.relative(repo, target)}? Type yes to confirm: `)).trim().toLowerCase() !== 'yes') return 'User declined deletion.';
  await fs.unlink(target);
  return `Deleted ${path.relative(repo, target)}.`;
}

async function findFile(repo, args) {
  const query = String(args.query || '').trim().toLowerCase();
  if (!query) throw new Error('A search query is required.');
  const matches = [];
  const ignored = new Set(['.git', 'node_modules', '.neutron']);
  const textExt = new Set(['.txt', '.md', '.html', '.css', '.js', '.json', '.ts', '.tsx', '.jsx', '.py', '.toml', '.yml', '.yaml', '.xml', '.csv', '.sh', '.ps1', '.c', '.h', '.cpp', '.rs', '.go']);
  async function walk(directory, depth) {
    if (matches.length >= 40 || depth > 8) return;
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      if (matches.length >= 40) break;
      if (item.isDirectory() && ignored.has(item.name)) continue;
      const absolute = path.join(directory, item.name);
      const relative = path.relative(repo, absolute);
      if (item.isDirectory() && !item.isSymbolicLink()) { await walk(absolute, depth + 1);continue; }
      if (!item.isFile()) continue;
      if (relative.toLowerCase().includes(query)) { matches.push(relative);continue; }
      if (textExt.has(path.extname(item.name).toLowerCase())) {
        try {
          const stat = await fs.stat(absolute);
          if (stat.size > 1024 * 1024) continue;
          const lines = (await fs.readFile(absolute, 'utf8')).split(/\r?\n/);
          for (let index = 0; index < lines.length && matches.length < 40; index += 1) {
            if (lines[index].toLowerCase().includes(query)) matches.push(`${relative}:${index + 1}: ${lines[index].trim().slice(0, 240)}`);
          }
        } catch {}
      }
    }
  }
  await walk(repo, 0);
  return matches.length ? matches.join('\n') : 'No matching files or text found.';
}

async function searchWeb(args) {
  const query = String(args.query || '').trim();
  if (!query) throw new Error('A search query is required.');
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    headers: { 'user-agent': 'Mozilla/5.0 NeutronCLI/0.1' }, signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`Search returned HTTP ${response.status}.`);
  const html = await response.text();
  const results = [];
  const pattern = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<(?:a|div)[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;
  let match;
  while ((match = pattern.exec(html)) && results.length < 8) results.push({ url: decodeHtml(match[1]), title: stripHtml(match[2]), excerpt: stripHtml(match[3]) });
  return results.length ? JSON.stringify(results, null, 2) : 'No search results were returned.';
}

function decodeHtml(value) {
  return value.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}
function stripHtml(value) { return decodeHtml(value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()); }

function planSteps(args) {
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 50) throw new Error('Provide 1–50 steps.');
  return args.steps.map((step, index) => `${index + 1}. ${String(step).slice(0, 500)}`).join('\n');
}

async function runShell(repo, args, ask) {
  const command = String(args.command || '').trim();
  if (!command || command.length > 2000) throw new Error('Enter a shell command under 2,000 characters.');
  if ((await ask(`Run this command in ${repo}?\n${command}\nType yes to confirm: `)).trim().toLowerCase() !== 'yes') return 'User declined to run the command.';
  const windows = process.platform === 'win32';
  const child = windows
    ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { cwd: repo, windowsHide: true })
    : spawn('/bin/sh', ['-lc', command], { cwd: repo, env: { PATH: process.env.PATH || '/usr/bin:/bin' } });
  let output = '', timedOut = false;
  const collect = (chunk) => { output += chunk.toString();if (output.length > 20000) output = output.slice(-20000); };
  child.stdout.on('data', collect);child.stderr.on('data', collect);
  const timer = setTimeout(() => { timedOut = true;child.kill(); }, 30000);
  const code = await new Promise((resolve, reject) => { child.on('error', reject);child.on('close', resolve); }).finally(() => clearTimeout(timer));
  return `${timedOut ? 'Command timed out after 30 seconds.' : `Exit code: ${code}.`}\n${output || '(no output)'}`;
}

async function runTool(name, args, { repo, ask }) {
  switch (name) {
    case 'create_file': return createFile(repo, args);
    case 'edit_file': return editFile(repo, args);
    case 'delete_file': return deleteFile(repo, args, ask);
    case 'find_file': return findFile(repo, args);
    case 'search_web': return searchWeb(args);
    case 'plan_steps': return planSteps(args);
    case 'shell': return runShell(repo, args, ask);
    case 'ask_user': return `User answered: ${await ask(`${String(args.question || 'Neutron has a question')}\n> `)}`;
    default: throw new Error(`Tool is not available: ${name}`);
  }
}

module.exports = { TOOL_NAMES, definitions, runTool };
