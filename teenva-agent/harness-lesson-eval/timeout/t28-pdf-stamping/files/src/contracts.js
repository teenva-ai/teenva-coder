import { runTool } from './run-tool.js';

export async function stampContract(contract, files, options) {
  const original = await files.read(contract.path);
  const stamped = await runTool('pdfstamp', original, options);
  const target = contract.path.replace(/\.pdf$/, '.signed.pdf');
  await files.write(target, stamped);
  return { id: contract.id, target, bytes: stamped.length };
}
