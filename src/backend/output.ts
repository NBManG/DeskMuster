import type { Settings } from '../contract/index.ts';

type Language = Settings['language'];

const withoutData = (message: string) => message.replace(/https?:\/\/\S+|“[^”]*”|"[^"]*"|`[^`]*`|[\w-]+\.[a-z0-9]{1,8}\b/giu, ' ');

export function replyLanguage(message: string, fallback: Language, ui = fallback, names: string[] = []): Language {
  // Remove longer names first so a computer name cannot split a task title.
  let prose = message.replace(/https?:\/\/[^\s，。！？]+|“[^”]*”|"[^"]*"|`[^`]*`|‘[^’]*’|「[^」]*」|『[^』]*』|(?<!\w)'[^']*'(?!\w)/giu, ' ');
  const mentioned = [...new Set(names)].filter(name => name && prose.includes(name));
  for (const name of mentioned.sort((a, b) => b.length - a.length)) prose = prose.replaceAll(name, ' ');
  // Keep a Chinese verb attached to an English filename.
  prose = prose.replace(/(?:[\w-][\w\p{Script=Han}-]*|\p{Script=Han}+[\d_-]*)\.[a-z0-9]{1,8}\b/giu, ' ');
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  if (han && ui === 'zh') return 'zh';
  const words = prose.match(/\b[a-z]+(?:['’][a-z]+)?\b/gi) ?? [];
  if (words.length < 3) return han ? 'zh' : fallback;

  // A product name or a list of labels can span several words.
  const grammar = /\b(a|an|the|i|we|you|it|they|me|my|our|your|this|that|these|those|is|are|was|were|can|could|would|should|do|does|did|have|has|how|what|where|when|why|which|please|as|to|for|with|from|into)\b/i;
  const command = /^(add|build|change|check|compare|copy|create|delete|draft|export|find|get|list|make|open|prepare|read|remove|rename|save|send|show|sort|summarize|translate|update|write)$/i;
  const sentence = grammar.test(prose) || command.test(words[0]!);
  if (han) return sentence && words.length > han ? 'en' : 'zh';
  return sentence || /[.?!]\s*$/.test(prose) ? 'en' : fallback;
}

// Prefer whole words. A single long identifier still needs a hard limit.
export function excerpt(text: string, limit: number, suffix = ''): string {
  const chars = [...text];
  if (chars.length <= limit) return text;
  const start = chars.slice(0, limit).join('');
  if (/\p{Script=Han}/u.test(start.at(-1) ?? '')) return start + suffix;
  const whole = /\s/u.test(chars[limit]!) ? start : start.replace(/\s+\S*$/u, '');
  return (whole.trimEnd() || start) + suffix;
}

export function taskTitle(text: string, chineseLimit = 16): string {
  const title = text.trim();
  const prose = withoutData(title);
  const han = prose.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = prose.match(/\b[a-z]{2,}\b/gi) ?? [];
  return han && (han >= words.length || /^\s*\p{Script=Han}/u.test(prose)) ? title.slice(0, chineseLimit) : excerpt(title, 40);
}

export function stepTitle(text: string): string {
  const match = /^\s*([^：:\n]+)(?:：|:(?!\d|\/\/))/.exec(text);
  const title = match?.[1]?.trim();
  if (!title) return text;
  if (/\p{Script=Han}/u.test(title)) return title.length <= 24 ? title : text;
  return excerpt(title, 40);
}

// The model may give both the folder name and its path, in either order.
export function noFolder(text: string, name: string): string {
  const plain = text.replace(/(?:file:\/\/)?\/home\/user\/work\/(?=[^\s/，。？、)"'”’）」』`])/g, '');
  const chinese = /\p{Script=Han}/u.test(name);
  const label = chinese ? name : String.raw`\b(?:[Tt]he +)?[Ww]ork +[Ff]older\b`;
  const path = /(?:file:\/\/)?\/home\/user\/work(?![\w-])\/?/.source;
  const wrap = (value: string) => {
    const quoted = `(?:["'“‘「『\`]${value}["'”’」』\`]|${value})`;
    return `(?:[(（] *${quoted} *[)）]|${quoted})`;
  };
  const folder = wrap(label), dir = wrap(path), gap = ' *(?:[:：] *)?';
  const pattern = `(?:${folder}${gap}${dir}(?:${gap}${folder})?|${dir}${gap}${folder}|${path})`;
  if (chinese) return plain.replace(new RegExp(` ?${pattern} ?`, 'gu'), name);
  // Preserve the article and capitalization of an existing English label.
  const first = new RegExp(`^[^a-zA-Z/]*(${label})`, 'u');
  return plain.replace(new RegExp(pattern, 'gu'), match => first.exec(match)?.[1] ?? name);
}
