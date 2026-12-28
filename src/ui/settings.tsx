import { useEffect, useState, type ReactNode } from 'react';
import type { Provider } from '../contract/index.ts';
import { releases } from '../contract/release.ts';
import './update.css';
import { ModelRow } from './models.tsx';
import { KeyField } from './first.tsx';
import { bridge, call, report, useB, useText } from './model.ts';
import { Button, Icon, Select, Spin } from './parts.tsx';

export function Settings() {
  const text = useText();
  const t = text.settings;
  const [editing, edit] = useState('');
  useEffect(() => { void bridge.call('refreshModels', {}); }, []);
  const providers = useB((s) => s.providers), settings = useB((s) => s.settings);
  const status = useB(s => s.updateStatus);
  const row = (name: string, note: string | null, control: ReactNode) => <div>{note ? <span><b>{name}</b><small>{note}</small></span> : <b>{name}</b>}{control}</div>;
  const themes = (['system', 'light', 'dark'] as const).map((id) => ({ id, name: t.themes[id] }));
  return (
    <div className="scroll"><div className="prefs"><h2>{t.title}</h2><div className="half">
      <section><h4>{t.keys}</h4><div className="grp">{providers.map((p) => <Key key={p.id} provider={p} editing={editing === p.id} setEditing={on => edit(on ? p.id : '')} />)}</div><p>{t.keysNote}</p></section>
      <section><h4>{t.models}</h4><div className="grp">
        <ModelRow role="boss" edit={edit} />
        <ModelRow role="hands" edit={edit} />
      </div><p>{text.models.help}</p>
      <h4>{t.software}</h4><div className="grp">
        {row(t.language, null, <Select label={t.language} value={settings.language} options={[{ id: 'zh', name: t.languages.zh }, { id: 'en', name: t.languages.en }]} onPick={(language) => void call('setSettings', { language })} />)}
        {row(t.theme, null, <Select label={t.theme} value={settings.theme} options={themes} onPick={(theme) => void call('setSettings', { theme })} />)}
        {status ? <>
          {row(t.version, t.updateNote(bridge.version, status),
            <Button className="b s" title={releases + 'latest'} onClick={() => void report(bridge.openWeb(releases + 'latest'))}>{t.releasePage}</Button>)}
          {row(t.update, t.checkNote, <Button className="update-switch" role="switch" aria-label={t.update}
            aria-checked={settings.autoUpdate} onClick={() => void call('setSettings', { autoUpdate: !settings.autoUpdate })} />)}
        </> : row(t.version, t.versionNote, <span>{bridge.version}</span>)}
      </div></section>
    </div></div></div>
  );
}

function Key({ provider: p, editing, setEditing }: { provider: Provider; editing: boolean; setEditing: (on: boolean) => void }) {
  const text = useText(), t = text.settings;
  if (editing) return <div className="p"><b>{p.name}</b><KeyField provider={p} id={`key-${p.id}`} autoFocus onDone={() => setEditing(false)} /><Button className="b g s" onPointerDown={(e) => e.preventDefault()} onClick={() => setEditing(false)}>{t.cancel}</Button></div>;
  return (
    <div className="p"><b>{p.name}</b><code>{p.key}</code>
      {p.state === 'none' ? <Button className="b s" aria-label={`${t.fill}${text.comma}${p.name}`} onClick={() => setEditing(true)}>{t.fill}</Button> : <>
        <span className={`ok ${p.state === 'bad' ? 'bad' : ''}`} role="status">{p.state === 'checking' ? <><Spin />{t.checking}</> : p.state === 'bad' ? <><Icon name="triangle-alert" />{t.bad}{(p.id === 'kimi' || p.id === 'minimax') && <small>{text.models.domestic}</small>}</> : <><Icon name="check" />{t.ok}</>}</span>
        <Button className="b g s" aria-label={`${t.change}${text.comma}${t.keyOf(p.name)}`} onClick={() => setEditing(true)}>{t.change}</Button></>}
    </div>
  );
}
