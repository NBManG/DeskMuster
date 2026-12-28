import { allow, chat, decline, paymentPattern } from './chat-zh.ts';

export { chat };
export const englishChat: typeof chat = {
  log: 'Conversation', save: 'Save as', option: text => text === allow ? 'Allow' : text === decline ? 'Decline' : text, tasks: n => `${n} task${n === 1 ? '' : 's'}`, waiting: n => `${n} waiting`,
  find: 'Search conversation', query: 'Search tasks or messages', hits: (n, total) => total ? `${n} / ${total}` : 'No matches',
  prev: 'Previous', next: 'Next', latest: 'Back to latest', cancel: 'Cancel', type: 'Type a reply', reply: name => `Reply to “${name}”`,
  answered: s => `You answered “${s}”`, clear: 'Cancel reply', changed: 'This question has changed. Select it again.', show: 'View final screen', waitingFor: name => `Waiting for “${name}”`,
  status: { run: 'Working', queued: 'Queued', ask: 'Needs you', failed: 'Failed', done: 'Completed', stopped: 'Stopped', ended: 'Ended', cancel: 'Canceled' },
  steps: (n, time) => `${n} step${n === 1 ? '' : 's'}${time ? ', took ' + time : ''}`, passed: n => `${n} step${n === 1 ? '' : 's'} complete`,
  duration: n => n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${n % 60}s`,
  again: 'Do this task again.', address: 'Open this address in your browser?', openWeb: 'Open website',
};

/** Only highlight a payment when both the payee and amount appear in the original text. */
export function payment(text: string): string[] {
  const m = paymentPattern.exec(text);
  const found = m ?? /^(.*?\bpay\s+)([$€£¥]\s*[\d,]+(?:\.\d+)?)(\s+to\s+)([^\n?!.,”]{1,50}?)([?!”].*|[.](?:\s.*)?|$)/is.exec(text)
    ?? /^(.*?\bpay\s+)([^\n?!.,”]{1,50}?)(\s+)([$€£¥]\s*[\d,]+(?:\.\d+)?)(.*)$/is.exec(text);
  return found ? found.slice(1) : [text];
}
