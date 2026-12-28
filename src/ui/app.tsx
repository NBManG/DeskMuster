import { useEffect, useState } from 'react';
import { Create } from './create.tsx';
import { Ghost } from './drag.tsx';
import { Foot } from './foot.tsx';
import { backend, bridge, go, useText, view } from './model.ts';
import { Spin } from './parts.tsx';
import { Quit } from './quit.tsx';
import { Side } from './side.tsx';
import { Stage } from './stage.tsx';

export function App() {
  const ready = backend.use((b) => b.state !== null && b.link !== 'incompatible');
  return ready ? <Main /> : <Waiting />;
}

function Waiting() {
  const text = useText();
  const incompatible = backend.use((b) => b.link === 'incompatible');
  const [slow, setSlow] = useState(false);
  // Avoid flashing a message on fast connections.
  useEffect(() => { const timer = setTimeout(() => { setSlow(true); bridge.ready(); }, 1200); return () => clearTimeout(timer); }, []);
  return <div className="wait">
    <div className="top" style={{ position: 'fixed', inset: '0 0 auto' }} />
    {incompatible ? <span role="alert">{text.link.incompatible}</span> : slow && <span role="status"><Spin />{text.link.connecting}</span>}
  </div>;
}

function Main() {
  const narrow = view.use((v) => v.narrow);
  useEffect(() => {
    // Wait for fonts before showing the window.
    // Chromium can throttle hidden windows to one frame per second.
    void document.fonts.ready.then(() => {
      let done = false;
      const show = () => { if (!done) { done = true; bridge.ready(); } };
      requestAnimationFrame(() => requestAnimationFrame(show));
      setTimeout(show, 40);
    });
    const key = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const ctrl = e.ctrlKey && !e.altKey && !e.shiftKey;
      if (ctrl && e.key === 'n') { e.preventDefault(); go({ kind: 'all' }); requestAnimationFrame(() => document.querySelector<HTMLElement>('.box textarea')?.focus()); }
      if (ctrl && e.key === ',') { e.preventDefault(); go({ kind: 'settings' }); }
      if (ctrl && e.key === 'b') { e.preventDefault(); view.set({ narrow: !view.get().narrow }); }
      if (e.key === 'Escape' && !e.defaultPrevented && !document.querySelector(':popover-open,dialog[open]')) {
        const { talk, at, replyTo } = view.get();
        if (replyTo) view.set({ replyTo: null });
        else if (talk) view.set({ talk: false }); else if (at.kind !== 'all') go({ kind: 'all' });
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);
  return (
    <>
      <div className={`win ${narrow ? 'narrow' : ''}`}><Side /><main className="main"><Stage /><Foot /></main></div>
      <Create /><Quit /><Ghost />
    </>
  );
}
