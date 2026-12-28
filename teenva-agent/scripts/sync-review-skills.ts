/**
 * Regenerate the Checks sections of solid-review and security-review SKILL.md from
 * `src/review-checklists.ts` (pack-derived titles). Hand-authored Procedure / Output stay.
 *
 *   node --experimental-strip-types scripts/sync-review-skills.ts
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatSecuritySkillChecks, formatSolidSkillChecks } from '../src/review-checklists.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const skillsRoot = path.resolve(here, '../../extensions/teenva-agent/assets/prompts/skills');

function replaceChecksSection(skillPath: string, section: string): void {
	const text = readFileSync(skillPath, 'utf8');
	const re = /^## Checks[\s\S]*?(?=\n## )/m;
	if (!re.test(text)) {
		throw new Error(`no Checks section in ${skillPath}`);
	}
	const next = text.replace(re, `${section.trimEnd()}\n\n`);
	writeFileSync(skillPath, next);
	console.log(`updated ${path.relative(process.cwd(), skillPath)}`);
}

replaceChecksSection(path.join(skillsRoot, 'solid-review/SKILL.md'), formatSolidSkillChecks());
replaceChecksSection(path.join(skillsRoot, 'security-review/SKILL.md'), formatSecuritySkillChecks());
