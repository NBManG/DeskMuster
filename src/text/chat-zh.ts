export const chat = {
  log: '对话记录', save: '另存', option: (text: string) => text, tasks: (n: number) => `${n} 件任务`, waiting: (n: number) => `${n} 件等你回答`,
  find: '搜索对话', query: '搜索任务或对话', hits: (n: number, total: number) => total ? `${n} / ${total}` : '没找到',
  prev: '上一个', next: '下一个', latest: '回到最新', cancel: '取消', type: '打字回答', reply: (name: string) => `回答“${name}”`,
  answered: (s: string) => `你回答了“${s}”`, clear: '取消回答', changed: '这个问题已经变了，请重新选。', show: '查看最后的画面', waitingFor: (name: string) => `等“${name}”做完再开始`,
  status: { run: '正在做', queued: '排队中', ask: '等你回答', failed: '没做成', done: '已完成', stopped: '已停下', ended: '结束了', cancel: '已取消' },
  steps: (n: number, time?: string) => `${n} 个步骤${time ? '，耗时 ' + time : ''}`, passed: (n: number) => `已完成 ${n} 个步骤`,
  duration: (n: number) => n < 60 ? `${n} 秒` : `${Math.floor(n / 60)} 分 ${String(n % 60).padStart(2, '0')} 秒`,
  again: '这件再做一次。',
  address: '用系统浏览器打开这个地址？', openWeb: '打开网页',
};

export const allow = '可以';
export const decline = '不可以';

// Capture the payee and amount in Chinese payment requests.
export const paymentPattern = /^(.*?(?:向|给)\s*)([^，。！？\n]{1,50}?)(\s*(?:支付|付款|转账)\s*)((?:[¥￥$€£]\s*[\d,]+(?:\.\d+)?|[\d,]+(?:\.\d+)?\s*(?:元|美元|人民币)))(.*)$/s;
