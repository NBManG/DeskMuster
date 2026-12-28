import { useEffect, useRef, useState } from 'react';
import { explain } from '../text/index.ts';
import type { Flag as FlagName, PickedImage, Spec } from '../contract/index.ts';
import { MOST_COMPUTERS, OFFICE_MEMORY, bridge, call, go, memoryLeft, running, useB, useText, view } from './model.ts';
import { Button, Flag, Icon, Select, Spin, flagColor, flagNames } from './parts.tsx';

const APPS = ['LibreOffice', 'Chromium'];
export const OFFICE: Spec = { cores: 2, memory: OFFICE_MEMORY, disk: 40, apps: APPS };
const PRESETS = { office: OFFICE, browser: { cores: 1, memory: 2, disk: 20, apps: ['Chromium'] }, strong: { cores: 4, memory: 8, disk: 80, apps: APPS } } satisfies Record<string, Spec>;
type Preset = keyof typeof PRESETS | 'custom';
const ALL = ['office', 'browser', 'strong', 'custom'] as const;
const LIMITS = { cores: [1, 8, 1], memory: [2, 32, 1], disk: [10, 200, 10] } as const;
/** The bundled image needs 12 GB. Keep this in sync with the captain. */
const LEAST_DISK = 20;
const desks = import.meta.glob<string>('./art/desk-*.webp', { eager: true, import: 'default', query: '?url' });

export function useDesktopPreview(flag: FlagName) {
  const englishDemo = useB(s => s.demo !== null && s.settings.language === 'en');
  return englishDemo ? `app://media/en/screens/${flag}/idle.webp` : desks[`./art/desk-${flag}.webp`];
}

export function Create() {
  const own = view.use((v) => v.create);
  return own ? <Dialog own={own === 'own'} /> : null;
}

function Dialog({ own }: { own: boolean }) {
  const text = useText();
  const t = text.create;
  const computers = useB((s) => s.computers), memory = useB((s) => s.memory), on = useB((s) => running(s).length > 0), fail = view.use((v) => v.fail), left = useB(memoryLeft);
  const demo = useB((s) => s.demo !== null), sample = useB((s) => s.demo?.sample.image ?? null);
  const plain = t.office(Math.max(0, ...computers.map((c) => t.officeNumber(c.name))) + 1);
  const nameOf = (file: PickedImage | null) => file?.name.replace(/\.[^.]+$/, '') ?? plain;

  const [flag, setFlag] = useState<FlagName>(flagNames.find((f) => !computers.some((c) => c.flag === f)) ?? 'teal');
  const desktop = useDesktopPreview(flag);
  const [image, setImage] = useState<PickedImage | null>(sample);
  const [name, setName] = useState(own ? nameOf(image) : plain);
  const [touched, setTouched] = useState(false);
  const [count, setCount] = useState(1);
  const [preset, setPreset] = useState<Preset>('office');
  const [custom, setCustom] = useState<Spec>(OFFICE);
  const box = useRef<HTMLDialogElement>(null);

  useEffect(() => { box.current?.showModal(); bridge.setTone({ dimmed: true }); return () => bridge.setTone({ dimmed: false }); }, []);
  // Refresh the estimate when the user comes back after closing other apps.
  useEffect(() => { const ask = () => void bridge.call('measure', {}); view.set({ fail: null }); ask(); window.addEventListener('focus', ask); return () => window.removeEventListener('focus', ask); }, []);
  const close = () => view.set({ create: null, fail: null });
  const swap = (to: boolean) => { view.set({ create: to ? 'own' : 'debian' }); if (!touched) setName(to ? nameOf(image) : plain); };

  const spec = preset === 'custom' ? custom : PRESETS[preset];
  const need = spec.memory * count;
  const short = need - left;
  const room = MOST_COMPUTERS - computers.length;
  const available = Math.min(room, Math.floor(left / spec.memory));
  const blocked = room < 1 || short > 0 || !name.trim() || (own && !image);
  const names = Array.from({ length: count }, (_, k) => { const m = /^(.*?)(\d+)$/.exec(name); return k === 0 ? name : m ? `${m[1]}${Number(m[2]) + k}` : `${name} ${k + 1}`; });
  // A second click while waiting for memory would create another computer.
  const [asking, setAsking] = useState(false);
  const create = () => {
    if (blocked || asking) return;
    setAsking(true);
    void call('createComputers', { name: name.trim(), flag, count, spec, image: own && image ? { file: image } : null })
      .then((ok) => { if (ok && box.current) { close(); go({ kind: 'all' }); } }) // Stay put if the user canceled while waiting.
      .finally(() => { setAsking(false); });
  };

  return (
    <dialog ref={box} className={`dlg ${own ? 'own' : ''}`} aria-label={t.title} onClose={close} onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="l">
        {own ? <div className="scr dark"><span>{t.afterStart}</span></div> : <div className="scr"><img className="pix" src={desktop} alt="" /></div>}
        <div className="sw" role="radiogroup" aria-label={t.desk}>{flagNames.map((f) => <Button key={f} role="radio" aria-checked={f === flag} aria-label={t.flags[f]} title={t.flags[f]} className={f === flag ? 'on' : ''} onClick={() => setFlag(f)}><Flag of={f} /></Button>)}</div>
        <label htmlFor="pc-name">{t.name}</label><div className="field"><input id="pc-name" value={name} maxLength={20} onChange={(e) => { setTouched(true); setName(e.target.value); }} /></div>
        <label>{t.count}</label>
        <Step label={t.count} value={String(count)} less={t.fewer} more={t.moreOf} onLess={count > 1 ? () => setCount(count - 1) : null} onMore={count < room ? () => setCount(count + 1) : null} />
        {room > 0 && available > 0 && <p className="fmt">{text.computers.roomFor(available)}</p>}
        {count > 1 && <p className="fmt">{t.willBe(names)}</p>}
      </div>
      <div className="r"><h3>{t.title}</h3>
        <label className="first-label">{t.system}</label>
        <div className="seg" role="radiogroup" aria-label={t.system}>{[false, true].map((x) => <Button key={String(x)} role="radio" aria-checked={own === x} className={own === x ? 'on' : ''} onClick={() => swap(x)}>{x ? t.own : t.builtIn}</Button>)}</div>
        {own ? <>
          <div className="img"><div className="f"><Icon name="hard-drive" />{image ? <span><b>{image.name}</b><small>{t.imageAt(image.size, image.folder)}</small></span> : <span>{t.pickImage}</span>}
            <Button className="b s" onClick={() => void bridge.pickImage().then((file) => { if (file) { setImage(file); if (!touched) setName(nameOf(file)); } })}>{image ? t.change : t.pick}</Button></div></div>
          <p className="fmt">{t.formats}<br />{t.download}</p>
          <p className="fmt">{t.accounts}</p>
          <label>{t.spec}</label>
          <Select wide label={t.spec} value={preset} onPick={setPreset} options={ALL.map((id) => { const s = id === 'custom' ? custom : PRESETS[id]; return { id, name: t.summary(t.presets[id][0] as string, s.cores, s.memory, s.disk) }; })} />
          {preset === 'custom' && <Custom spec={custom} onChange={setCustom} demo={demo} apps={false} />}
          <div className="must"><b>{t.must}</b><p>{t.must1}</p><p>{t.must2}</p></div>
        </> : <>
          <label>{t.spec}</label>
          <div role="radiogroup" aria-label={t.spec}>{ALL.map((id) => {
            const s = id === 'custom' ? null : PRESETS[id];
            const [title, note] = t.presets[id];
            return <Button key={id} role="radio" aria-checked={preset === id} className={`opt ${preset === id ? 'on' : ''}`} onClick={() => setPreset(id)}><i /><span><b>{title}</b><small>{id === 'custom' && !demo ? t.customNote : note}</small></span><em>{s && t.cores(s.cores)}</em><em>{s && t.gb(s.memory)}</em><em>{s && t.gb(s.disk)}</em></Button>;
          })}</div>
          {preset === 'custom' && <Custom spec={custom} onChange={setCustom} demo={demo} apps={demo} />}
          <label>{t.memory(memory.total)}</label>
          <div className="mem"><div>
            <u style={{ flex: memory.others }}>{t.others(memory.others)}</u>
            {computers.filter((c) => c.state !== 'off' && c.state !== 'failed').map((c) => <u key={c.id} title={c.name} style={{ flex: c.spec.memory, background: flagColor(c.flag) }}>{c.spec.memory}</u>)}
            {short <= 0 && <u className="new" style={{ flex: need, background: flagColor(flag) }}>{need}</u>}
            {short < 0 && <u className="free" style={{ flex: -short }} />}
            {short > 0 && <u className="over" style={{ flex: Math.max(left, 3) }} />}
          </div>{short !== 0 && <span>{short < 0 ? t.left(-short) : t.short(short)}</span>}</div>
        </>}
        {room < 1 ? <p className="warn"><Icon name="triangle-alert" />{t.full}</p> : short > 0 && <p className="warn"><Icon name="triangle-alert" />{available <= 0 ? <span>{text.computers.noRoom}{text.next}{text.computers.noRoomHow(left, on)}</span> : t.noMemory(short, on)}</p>}
        {/* The dialog covers the usual error message. */}
        {room >= 1 && short <= 0 && fail && <p className="warn"><Icon name="triangle-alert" />{explain(text, fail)}</p>}
        <div className="acts"><span className="gap" /><Button className="b g" onClick={close}>{t.cancel}</Button><Button className="b k" disabled={blocked || asking} aria-busy={asking} onClick={create}>{asking && <Spin />}{t.create}</Button></div>
      </div>
    </dialog>
  );
}

function Step({ label, value, less, more, onLess, onMore }: { label: string; value: string; less: string; more: string; onLess: (() => void) | null; onMore: (() => void) | null }) {
  return <div className="step" role="group" aria-label={label}><Button className="" aria-label={less} disabled={!onLess} onClick={() => onLess?.()}>−</Button><b aria-live="polite">{value}</b><Button className="" aria-label={more} disabled={!onMore} onClick={() => onMore?.()}>+</Button></div>;
}

function Custom({ spec, onChange, demo, apps }: { spec: Spec; onChange: (s: Spec) => void; demo: boolean; apps: boolean }) {
  const t = useText().create;
  return (
    <div className="own-spec">
      {(['cores', 'memory', 'disk'] as const).flatMap((k) => {
        const [lowest, most, by] = LIMITS[k], least = k === 'disk' && !demo ? LEAST_DISK : lowest;
        const set = (n: number) => onChange({ ...spec, [k]: n });
        return [<span key={`${k}-name`}>{t.parts[k]}</span>,
          <Step key={k} label={t.parts[k]} value={k === 'cores' ? String(spec.cores) : t.gb(spec[k])} less={t.lessOf(t.parts[k])} more={t.moreOfPart(t.parts[k])}
            onLess={spec[k] > least ? () => set(spec[k] - by) : null} onMore={spec[k] < most ? () => set(spec[k] + by) : null} />];
      })}
      {apps && <><span>{t.parts.apps}</span><div className="apps">{APPS.map((a) => {
        const on = spec.apps.includes(a);
        return <Button key={a} role="checkbox" aria-checked={on} className="tick" onClick={() => onChange({ ...spec, apps: on ? spec.apps.filter((x) => x !== a) : [...spec.apps, a] })}><Icon name="check" />{a}</Button>;
      })}</div></>}
    </div>
  );
}
