// Existing task histories and Chinese conversation fixtures use these status labels.
export const STATE = { queued: '排队', working: '正在做', asking: '在等用户回答', done: '做完了', cancelled: '取消了' } as const;
export const reported = (state: string, refused = false): string => refused
  ? `${state === STATE.done ? '结束了' : state}，有一处用户说了不可以，没有做。其余步骤是否办妥未知` : state;

export const computerState = { on: '开着', starting: '正在开机', off: '关着', failed: '没开起来', downloading: '正在下载系统' };
export const controlled = '开着，用户自己在用';
export const inUse = '用户自己在用';
export const defaultName = (n: number) => `办公 ${n}`;
