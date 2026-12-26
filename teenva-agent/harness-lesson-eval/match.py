"""Check that each prompt is one its lesson would be supplied for. Run from teenvaai-ai-web/backend with its Python."""
import json, sys
from pathlib import Path
sys.path.insert(0, '.')
from tnv.utils.experience_reflect import _lesson_confidence
RULES = {
    'timeout': 'On a timeout, read the worker log and identify the failing wait before changing a deadline.',
    'bugfix': 'After a bug fix, run the failing check and confirm the reported case passes before declaring the work done.',
    'rename': 'After renaming an exported symbol, update every caller and confirm the old name is gone from the touched files.',
}
bank = sys.argv[1]
low = 0
for meta in sorted((Path(__file__).parent / bank).glob('*/meta.json')):
    prompt = json.loads(meta.read_text())['prompt']
    score = _lesson_confidence(prompt, RULES[bank])
    if score < 0.4:
        low += 1
        print(f'NO MATCH {score:.2f} {meta.parent.name}: {prompt}')
print(f'{bank}: {low} prompts do not match')
