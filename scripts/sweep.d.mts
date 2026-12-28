export interface Found { pid: number; name: string; type: string }
export interface Which { windows?: boolean; type?: string; pid?: number }
export function allowed(folder: string, local: string): string;
export function find(folder: string, since: number, which?: Which): Found[];
export function sweep(folder: string, since: number, which?: Which): Found[];
