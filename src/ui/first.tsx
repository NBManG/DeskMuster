import { useRef, useState } from 'react';
import type { Provider } from '../contract/index.ts';
import { OFFICE, useDesktopPreview } from './create.tsx';
import { call, modelName, useB, useText, view } from './model.ts';
import { Button, Icon, Select, Spin } from './parts.tsx';

export function First() {
  const text = useText();
  const t = text.first;
  const desk = useDesktopPreview('teal');
  const providers = useB((s) => s.providers);
  const demo = useB((s) => s.demo !== null);
  const boss = useB((s) => modelName(s, 'boss')), hands = useB((s) => modelName(s, 'hands'));
  const [picked, setPicked] = useState('openrouter');
  const provider = providers.find((p) => p.id === picked) ?? (providers[0] as Provider);
  const roles = useB(s => s.models);
  const choose = !demo && Object.values(roles).some(model => !providers.some(p => p.state === 'ok' && model.startsWith(p.id + ':')));
  const ready = providers.some((p) => p.state === 'ok');
  const field = useRef<HTMLDivElement>(null);
  const [needsKey, prompt] = useState(false);
  const afterKey = (does: () => void) => { if (ready) does(); else { prompt(true); field.current?.querySelector<HTMLElement>('input,button')?.focus(); } };

  // Waiting for another computer to release memory can take several seconds.
  const [asking, setAsking] = useState(false);
  const create = () => { setAsking(true); void call('createComputers', { name: text.create.office(1), flag: 'teal', count: 1, spec: OFFICE, image: null }).finally(() => { setAsking(false); }); };

  return (
    <div className="scroll"><div className="begin"><h1>{t.title}</h1><div className="pair">
      <section><h3>{t.model}</h3>
        <label>{t.provider}</label>
        <Select className="field" label={t.provider} value={picked} options={providers.map(({ id, name }) => ({ id, name }))} onPick={setPicked} />
        <label htmlFor="first-key">{t.key}</label>
        <div ref={field}><KeyField key={provider.id} provider={provider} id="first-key" /></div>
        <p role="status">{needsKey && !ready && provider.state === 'none' ? t.keyFirst : provider.state === 'bad' ? t.keyBadHow : demo && provider.state === 'none' ? t.demoKey : t.note(provider.name)}</p>
        {ready && choose ? <Button className="b s" onClick={() => view.set({ at: { kind: 'settings' } })}>{text.models.change}</Button> : <div className="duo"><span>{text.models.boss}</span><b>{boss}</b><span>{text.models.hands}</span><b>{hands}</b></div>}
      </section>
      <section><h3>{t.computer}</h3><div className="scr"><img className="pix" src={desk} alt="" /></div>
        <div className="spec"><b>{t.office}</b><small>{t.officeNote}{!demo && ' ' + t.firstDownload}</small></div>
        <Button className="b k wide" disabled={asking} aria-busy={asking} onClick={() => afterKey(create)}>{asking && <Spin />}{t.create}</Button>
        <div className="two-links"><Button className="b g" onClick={() => afterKey(() => view.set({ create: 'debian' }))}>{t.otherSpec}</Button><Button className="b g" onClick={() => afterKey(() => view.set({ create: 'own' }))}>{t.ownImage}</Button></div>
      </section>
    </div></div></div>
  );
}

/** Show only the masked key after entry. */
export function KeyField({ provider: p, id, onDone, autoFocus = false }: { provider: Provider; id: string; onDone?: () => void; autoFocus?: boolean }) {
  const t = useText().first;
  // Keep unsubmitted edits when provider state changes elsewhere.
  const [editing, setEditing] = useState(autoFocus);
  const typing = editing || p.state === 'none';
  const save = (value: string) => {
    if (!value.trim()) return;
    setEditing(false);
    void call('setKey', { provider: p.id, key: value });
    onDone?.();
  };
  if (!typing) {
    return (
      <Button className="field key" id={id} onClick={() => setEditing(true)}>{p.key}
        <span>{p.state === 'checking' ? <><Spin />{t.checking}</> : p.state === 'bad' ? <><Icon name="triangle-alert" />{t.keyBad}</> : <><Icon name="check" />{t.keyOk}</>}</span></Button>
    );
  }
  return (
    <div className="field key"><input id={id} type="password" autoComplete="off" autoFocus={autoFocus} placeholder={t.keyHint}
      onPaste={(e) => { e.preventDefault(); save(e.clipboardData.getData('text')); }}
      onChange={(e) => setEditing(autoFocus || e.currentTarget.value !== '')}
      onBlur={(e) => { save(e.currentTarget.value); e.currentTarget.value = ''; }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { save(e.currentTarget.value); e.currentTarget.value = ''; } if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.value = ''; onDone?.(); setEditing(false); } }} /></div>
  );
}
