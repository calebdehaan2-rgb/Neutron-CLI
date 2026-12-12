#!/usr/bin/env node
'use strict';

const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs/promises');
const { definitions, runTool, TOOL_NAMES } = require('./tools');

let MODEL = process.env.OLLAMA_MODEL || 'qwen3.5:4b';
const OLLAMA_HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const MAX_TOOL_ROUNDS = 12;
const enabledTools = new Set(TOOL_NAMES);
const messages = [];
const systemPrompt = [
  'You are Neutron, a careful local-first coding and creative agent running in a terminal.',
  'Use the supplied tools to inspect and change the selected repository. The user approves shell commands and deletions in the terminal.',
  'The selected repository path is included in each request. Treat it as the source of truth, even if earlier messages mention another path.',
  'For a new file, use create_file. Use edit_file only after find_file or another result confirms the file already exists. Tool file paths must be relative to the selected repository.',
  process.platform === 'win32' ? 'Shell commands run in PowerShell on Windows. Use PowerShell syntax such as Get-ChildItem; do not use Unix mkdir -p, ls, or dir /b syntax.' : 'Shell commands run in a POSIX shell.',
  'Do not use shell just to create or inspect files; use create_file, edit_file, or find_file. If a tool fails, adjust using the error instead of repeating the same action.',
  'Never claim work succeeded unless the tool result confirms it. Ask focused questions when requirements are unclear.',
  'When returning copyable code or text, use fenced blocks with no language identifier after the opening fence.',
].join('\n');

let repository = process.cwd();
let busy = false;
let closing = false;
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdout.isTTY) });

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('Neutron CLI — local-first project agent');
  console.log('Usage: neutron [--help]');
  console.log('Start the interactive prompt, then use /repo, /tools, /clear, or /help.');
  rl.close();
  process.exit(0);
}

function color(code, text) { return process.stdout.isTTY ? `\u001b[${code}m${text}\u001b[0m` : text; }
function printPrompt() { if (!closing) rl.setPrompt(`${color('35', 'neutron')}> `), rl.prompt(); }
function showHelp() {
  console.log(`\n${color('1;36', 'Neutron CLI commands')}`);
  console.log('  /repo <full-path>                 Set the working directory for tools');
  console.log('  /repo                              Show the current repository');
  console.log('  /model <ollama_model>              Switch the Ollama model for this session');
  console.log('  /model                             Show the current model');
  console.log('  /tools                             List available tools');
  console.log('  /tools <tool> enabled              Enable a tool');
  console.log('  /tools <tool> disabled             Disable a tool');
  console.log('  /clear                             Clear the current chat context');
  console.log('  /help                              Show this help');
  console.log('  /exit                              Quit Neutron\n');
}

function ask(question) {
  return new Promise((resolve) => rl.question(question, resolve));
}

function showTools() {
  console.log('\nTools:');
  for (const tool of TOOL_NAMES) console.log(`  ${enabledTools.has(tool) ? color('32', 'enabled ') : color('90', 'disabled')} ${tool}`);
  console.log('');
}

async function handleCommand(line) {
  const [command, ...rest] = line.trim().split(/\s+/);
  const rawArgument = line.trim().slice(command.length).trim();
  if (command === '/help' || command === '/?') return showHelp();
  if (command === '/exit' || command === '/quit') { closing = true;rl.close();return; }
  if (command === '/clear') { messages.length = 0;console.log(color('90', 'Chat context cleared.'));return; }
  if (command === '/repo') {
    if (!rawArgument) return console.log(`Working directory: ${repository}`);
    let requested = rawArgument;
    if ((requested.startsWith('"') && requested.endsWith('"')) || (requested.startsWith("'") && requested.endsWith("'"))) requested = requested.slice(1, -1);
    if (requested.startsWith('<') && requested.endsWith('>')) requested = requested.slice(1, -1);
    const candidate = path.resolve(requested);
    try {
      const stat = await fs.stat(candidate);
      if (!stat.isDirectory()) throw new Error('That path is not a directory.');
      repository = await fs.realpath(candidate);
      console.log(`Working directory set to ${color('36', repository)}`);
    } catch (error) { console.log(color('31', `Could not set repository: ${error.message}`)); }
    return;
  }
  if (command === '/model') {
    if (!rawArgument) return console.log(`Current model: ${color('36', MODEL)}`);
    let requested = rawArgument;
    if ((requested.startsWith('"') && requested.endsWith('"')) || (requested.startsWith("'") && requested.endsWith("'"))) requested = requested.slice(1, -1);
    if (requested.startsWith('<') && requested.endsWith('>')) requested = requested.slice(1, -1);
    if (!requested || requested.length > 128 || /\s|[\u0000-\u001f]/.test(requested)) return console.log(color('31', 'Use one Ollama model name, for example /model qwen3.5:4b.'));
    MODEL = requested;
    console.log(`Model set to ${color('36', MODEL)} for this session. Make sure it is available in Ollama.`);
    return;
  }
  if (command === '/tools') {
    if (!rest.length) return showTools();
    const [name, state] = rest;
    if (!TOOL_NAMES.includes(name)) return console.log(color('31', `Unknown tool: ${name}. Use /tools to list tools.`));
    if (state === 'enabled') { enabledTools.add(name);console.log(`${name} enabled.`);return; }
    if (state === 'disabled') { enabledTools.delete(name);console.log(`${name} disabled.`);return; }
    return console.log('Usage: /tools <tool> <enabled|disabled>');
  }
  console.log(color('90', `Unknown command: ${command}. Use /help.`));
}

function normalizeArguments(value) {
  if (typeof value === 'string') { try { return JSON.parse(value); } catch { return {}; } }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

async function runAgent(userText) {
  const turnMessages = [
    { role: 'system', content: `${systemPrompt}\nSelected repository (absolute path): ${repository}` },
    ...messages,
    { role: 'user', content: userText },
  ];
  messages.push({ role: 'user', content: userText });

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    let response;
    try {
      const toolList = definitions(enabledTools);
      response = await fetch(`${OLLAMA_HOST}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, stream: false, messages: turnMessages, ...(toolList.length ? { tools: toolList } : {}) }),
        signal: AbortSignal.timeout(10 * 60 * 1000),
      });
    } catch (error) {
      messages.pop();
      console.log(color('31', `Could not reach Ollama at ${OLLAMA_HOST}: ${error.message}`));
      return;
    }
    if (!response.ok) {
      messages.pop();
      console.log(color('31', `Ollama returned HTTP ${response.status}: ${(await response.text()).slice(0, 1000)}`));
      return;
    }

    const data = await response.json();
    const assistant = data.message || {};
    const calls = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
    if (!calls.length) {
      const answer = assistant.content || '(The model returned an empty response.)';
      console.log(`\n${color('1;35', 'Neutron')}\n${answer}\n`);
      messages.push({ role: 'assistant', content: assistant.content || '' });
      return;
    }

    turnMessages.push({ role: 'assistant', content: assistant.content || '', tool_calls: calls });
    if (assistant.content) console.log(`\n${color('1;35', 'Neutron')}\n${assistant.content}`);
    for (const call of calls) {
      const name = call.function?.name;
      const args = normalizeArguments(call.function?.arguments);
      if (!enabledTools.has(name)) {
        turnMessages.push({ role: 'tool', tool_name: name || 'unknown', content: `Tool ${name} is currently disabled.` });
        continue;
      }
      console.log(`${color('36', `Using ${name}`)} ${JSON.stringify(args)}`);
      try {
        const result = await runTool(name, args, { repo: repository, ask });
        const content = typeof result === 'string' ? result : JSON.stringify(result);
        console.log(color('90', content.slice(0, 8000)));
        turnMessages.push({ role: 'tool', tool_name: name, content });
      } catch (error) {
        console.log(color('31', `Tool error: ${error.message}`));
        turnMessages.push({ role: 'tool', tool_name: name, content: `Tool error: ${error.message}` });
      }
    }
  }

  console.log(color('33', 'Reached the tool-call limit. Ask Neutron to continue.'));
  messages.push({ role: 'assistant', content: 'The turn reached the tool-call limit.' });
}

rl.on('line', async (line) => {
  const text = line.trim();
  if (!text) return printPrompt();
  if (busy) { console.log(color('90', 'Neutron is still working; wait for the current turn to finish.'));return; }
  if (text.startsWith('/')) {
    await handleCommand(text);
    return printPrompt();
  }
  busy = true;
  console.log(color('90', `Model: ${MODEL} · Working directory: ${repository}`));
  try { await runAgent(text); }
  catch (error) { console.error(color('31', `Unexpected error: ${error.message}`)); }
  finally { busy = false;printPrompt(); }
});

rl.on('close', () => { closing = true;console.log('\nGoodbye from Neutron.'); });

console.log(`${color('1;35', 'Neutron CLI')} ${color('90', `· ${MODEL}`)}`);
console.log(`Working directory: ${repository}`);
console.log('Type a request, or use /help for commands.\n');
showHelp();
printPrompt();
