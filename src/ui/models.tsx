import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ModelOption, Role, Fail } from '../contract/index.ts';
import { explain } from '../text/index.ts';
import { bridge, modelName, useB, useText } from './model.ts';
import { Button, Icon, Item, Menu, Spin, usePop, useTabFocus } from './parts.tsx';

export function ModelRow({ role, edit }: { role: Role; edit: (id: string) => void }) {
  const providers = useB(s => s.providers), using = useB(s => s.models[role]);
  const text = useText(), t = text.models, label = t[role];
  const [pending, setPending] = useState('');
  const current = providers.find(p => using.startsWith(p.id + ':'))?.id;
  const provider = pending || current || providers.find(p => p.state === 'ok')?.id || 'openrouter';
  const catalog = useB(s => s.catalogs[provider] ?? s.catalogs.openrouter!);
  const active = useB(s => modelName(s, role));
  const [query, setQuery] = useState(''), [trying, setTrying] = useState(''), [error, setError] = useState<Fail | null>(null);
  const [passed, setPassed] = useState('');
  const company = usePop(), list = usePop(), search = useRef<HTMLInputElement>(null);
  const tabFocus = useTabFocus(list.open);
  const selected = !pending || current === provider ? active : t.pick;
  const name = providers.find(p => p.id === provider)?.name ?? '';
  const needle = query.trim().toLowerCase();
  const rows = list.open ? catalog.models.filter(m => (m[role] || m.manual) && (!needle || m.name.toLowerCase().includes(needle) || m.upstream.toLowerCase().includes(needle))) : [];
  const add = needle && !rows.some(m => [m.upstream, m.name].some(n => n.toLowerCase() === needle));

  useLayoutEffect(() => {
    if (!list.open) return;
    search.current?.focus();
    list.pop.ref.current?.querySelector('.model-results')?.scrollTo(0, 0);
  }, [list.open, query, list.pop.ref]);

  async function choose(item?: ModelOption) {
    list.close();
    setError(null);
    setPassed('');
    setTrying(item?.name ?? query.trim());
    try {
      const added = item ? { ok: true as const, model: item.id } : await bridge.call('addModel', { provider, name: query.trim() });
      if (!added.ok) { setError(added.why); return; }
      const model = added.model!;
      const reply = await bridge.call('setModel', { role, model });
      if (reply.ok) { setPending(''); setPassed(model); } else setError(reply.why);
    } finally { setTrying(''); }
  }

  async function remove(model: string) {
    const reply = await bridge.call('removeModel', { model });
    setError(reply.ok ? null : reply.why);
    if (!reply.ok) list.close();
    else search.current?.focus();
  }

  function navigate(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const items = [...list.pop.ref.current!.querySelectorAll<HTMLButtonElement>('.mi')];
    const at = items.indexOf(e.target as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      (items[at + (e.key === 'ArrowDown' ? 1 : -1)] ?? (at < 0 ? items.at(-1) : search.current))?.focus();
    } else if (e.key === 'Enter' && e.target === search.current) {
      e.preventDefault();
      items[0]?.click();
    } else if (e.key === 'Tab' && !e.shiftKey && e.target === search.current) {
      if (items.length) { e.preventDefault(); items[0]?.focus(); }
    }
  }

  return <div className="model-row">
    <span><b>{label}</b><small>{role === 'boss' ? text.settings.bossNote : text.settings.handsNote}</small></span>
    <div className="model-pickers">
      <Button className="to on" disabled={!!trying} aria-label={t.provider(label) + text.label + name} {...company.button}><span>{name}</span><Icon name="chevron-down" size={14} /></Button>
      <Menu pop={company} label={t.provider(label)} className="menu provider-menu">
        {providers.map(p => <Item key={p.id} pop={company} on={provider === p.id} onPick={() => {
          setError(null); setPassed('');
          if (p.state !== 'ok') { edit(p.id); return; }
          setPending(p.id); setQuery(''); list.show();
        }}>{p.name}{p.state !== 'ok' ? <small>{p.state === 'none' ? text.settings.fill : text.settings.change}</small> : provider === p.id && <Icon name="check" />}</Item>)}
      </Menu>
      <Button className="to on" disabled={!!trying} aria-label={label + text.label + (trying || selected)} {...list.button} onClick={() => setQuery('')}><span>{trying || selected}</span><Icon name="chevron-down" size={14} /></Button>
      <div {...list.pop} className="pop menu model-menu" role="dialog" aria-label={label} onKeyDown={navigate}>
        <input {...tabFocus} ref={search} aria-label={t.search} placeholder={t.search} value={query} maxLength={161} spellCheck={false} autoComplete="off" onChange={e => setQuery(e.target.value)} />
        <div className="model-results" role="menu" aria-label={label}>
          {rows.map(m => <div key={m.id} className="model-item">
            <button type="button" className="mi" tabIndex={-1} role="menuitemradio" aria-label={m.name} aria-checked={using === m.id} title={m.upstream} onClick={() => void choose(m)}>
              <span>{m.name}</span>{m.probe === 'unsupported' ? <small>{t.noTools}</small> : role === 'hands' && m.probe === 'tools' ? <small>{t.noSight}</small> : m.probe === 'retry' ? <small>{t.retry}</small> : null}{(m.probe === 'pixels' || m.probe === 'thousandths' || role === 'boss' && m.probe === 'tools') && <small>{t.tried}</small>}{using === m.id && <Icon name="check" />}
            </button>
            {m.manual && <button type="button" className="mi drop-model" role="menuitem" tabIndex={-1} aria-label={t.remove(m.upstream)} onClick={() => void remove(m.id)}><Icon name="trash-2" size={15} /></button>}
          </div>)}
          {add && <button type="button" className="mi add-model" tabIndex={-1} role="menuitem" onClick={() => void choose()}><Icon name="plus" size={15} /><span>{t.use(query.trim())}</span></button>}
        </div>
      </div>
    </div>
    <div role="status" className="model-status">
      {trying ? <small><Spin />{t.check[role]}</small> : error ? <small>{explain(text, error)}</small> : passed === using ? <small><Icon name="check" size={14} />{t.passed}</small> : pending && selected === t.pick ? <small>{t.current(active)}</small> : null}
      {provider !== 'openrouter' && <small>{t.untested}</small>}
      {catalog.loading ? <small><Spin />{t.loading}</small> : catalog.error && <small>{t.offline}</small>}
    </div>
  </div>;
}
