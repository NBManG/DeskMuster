declare module 'pngjs' {
  export class PNG {
    constructor(size: { width: number; height: number });
    data: Buffer;
    width: number;
    height: number;
    static bitblt(from: PNG, to: PNG, fromX: number, fromY: number, width: number, height: number, toX: number, toY: number): void;
    static sync: {
      read(file: Buffer): { width: number; height: number; data: Buffer };
      write(png: PNG, how?: { colorType: number; inputHasAlpha: boolean; deflateLevel: number; filterType: number }): Buffer;
    };
  }
}
