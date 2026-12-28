export const after = (title: string): string => title.startsWith('写') ? `写完${title.slice(1)}` : `做完${title}`;

export const officeName = /^(?:办公|Office) (\d+)$/;

export const approvalCommand = /(可以吗？|再交一次吗？)命令是：/;
export const commandLabel = '命令是：';
