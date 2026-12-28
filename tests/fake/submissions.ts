import { execFileSync } from 'node:child_process';

// Load the same suffixes the guest appends to its submission records.
export const submissions: { en: string[]; zh: string[] } = JSON.parse(execFileSync('python3', ['-B', '-c', `
import dialogs, json
print(json.dumps({
    "en": [dialogs.UNCERTAIN_EN, dialogs.INTERRUPTED_EN],
    "zh": [dialogs.UNCERTAIN, dialogs.INTERRUPTED],
}))
`], { cwd: 'guest', encoding: 'utf8' }));
