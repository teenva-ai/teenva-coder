import { spawn as nodeSpawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const tools = JSON.parse(readFileSync(new URL('./tools.json', import.meta.url), 'utf8'));

export function runTool(name, input, { spawn = nodeSpawn, timers = globalThis } = {}) {
  const { command, args, limitMs } = tools[name];
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const output = [];
    const timer = timers.setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`${name} timed out after ${limitMs}ms`));
    }, limitMs);

    child.stdout.on('data', chunk => output.push(chunk));
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', code => {
      timers.clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new Error(`${name} exited with ${code}`));
    });
    child.stdin.write(input);
  });
}
