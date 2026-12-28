import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';
import icons from './icons.svg?raw';
import { connect } from './model.ts';
import './style.css';

const dark = matchMedia('(prefers-color-scheme: dark)');
const dress = () => { document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light'; };
dress();
dark.addEventListener('change', dress);

const sprite = document.createElement('div');
sprite.innerHTML = icons;
document.body.prepend(sprite);

connect();
createRoot(document.getElementById('root') as HTMLElement).render(<App />);
