import type { Settings } from '../../contract/index.ts';
import { english } from './words-en.ts';
import { say } from './words-zh.ts';

export { say };

// The guest uses this line to separate user input from app context.
export const ADDED = 'The app added the following context. These are not the user’s words:';

export const words = (language: Settings['language']): typeof say => language === 'en' ? english : say;
