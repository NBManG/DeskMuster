// Separate Latin names and numbers from adjacent Chinese characters.
export const pad = (name: string) => /[\dA-Za-z]$/.test(name) ? `${name} ` : name;
export const lead = (name: string) => /^[\dA-Za-z]/.test(name) ? ` ${name}` : name;

/** “a”, “a and b”, “a, b and c”. */
export const list = (names: string[]) => names.length < 3 ? names.join(' and ') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);
